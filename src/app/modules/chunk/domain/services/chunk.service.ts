import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  OnModuleInit,
} from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import {
  Chunk,
  ChunkInput,
  ChunkOverride,
  SearchHit,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
import {
  CHUNK_SERVICE_NAME,
  ChunkServiceClient,
  SearchChunksRequest,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_service';
import {
  DOCUMENT_SERVICE_NAME,
  DocumentServiceClient,
} from 'src/app/common-proto/messages/domain_knowledge/document/document_service';
import { KNOWLEDGE_GRPC_SERVICE } from 'src/app/common/constants/grpc.constants';
import { embeddingInput } from 'src/app/common/utils/embedding-input.util';
import { collectAllPages, grpcCall } from 'src/app/common/utils/grpc-call.util';
import { countTokens } from 'src/app/common/utils/token-count.util';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { LOW_CONFIDENCE_LINE } from 'src/app/modules/ingestion/domain/utils/confidence.util';
import {
  IChunkService,
  ReplacedChunk,
} from '../interfaces/chunk-service.interface';
import {
  ReplaceResult,
  replaceAt,
  StaleTextError,
} from '../utils/replace-at.util';

/** Generous upper bound: a chunk is ~400 tokens, a correction may add a little. */
export const MAX_CONTENT_LENGTH = 8000;

@Injectable()
export class ChunkService extends IChunkService implements OnModuleInit {
  private chunkServiceClient: ChunkServiceClient;
  /**
   * Read directly over gRPC for a chunk's file name (re-embedding needs it):
   * the document module already depends on this one.
   */
  private documentServiceClient: DocumentServiceClient;

  constructor(
    @Inject(KNOWLEDGE_GRPC_SERVICE) private readonly clientGrpc: ClientGrpc,
    private readonly ollama: OllamaService,
  ) {
    super();
  }

  onModuleInit() {
    this.chunkServiceClient =
      this.clientGrpc.getService<ChunkServiceClient>(CHUNK_SERVICE_NAME);
    this.documentServiceClient =
      this.clientGrpc.getService<DocumentServiceClient>(DOCUMENT_SERVICE_NAME);
  }

  async getChunk(id: string): Promise<Chunk> {
    const { chunk } = await grpcCall(() =>
      this.chunkServiceClient.getChunk({ id }),
    );
    return chunk!;
  }

  listChunks(documentId: string): Promise<Chunk[]> {
    return collectAllPages((page, limit) =>
      grpcCall(() =>
        this.chunkServiceClient.listChunks({ documentId, page, limit }),
      ),
    );
  }

  async createChunks(
    documentId: string,
    chunks: ChunkInput[],
  ): Promise<number> {
    const { count } = await grpcCall(() =>
      this.chunkServiceClient.createChunks({ documentId, chunks }),
    );
    return count;
  }

  async searchChunks(request: SearchChunksRequest): Promise<SearchHit[]> {
    const { hits } = await grpcCall(() =>
      this.chunkServiceClient.searchChunks(request),
    );
    return hits;
  }

  async correctChunk(id: string, content: string): Promise<Chunk> {
    return this.save(await this.getChunk(id), content);
  }

  async replaceInChunk(
    id: string,
    before: string,
    after: string,
    starts: number[] = [],
  ): Promise<ReplacedChunk> {
    const current = await this.getChunk(id);
    let replaced: ReplaceResult;
    try {
      replaced = replaceAt(current.content, before, after, starts);
    } catch (e) {
      if (e instanceof StaleTextError) throw new ConflictException(e.message);
      throw e;
    }
    // Compare-and-set: refused (409) if someone changed the chunk meanwhile.
    const chunk = await this.save(current, replaced.content, current.content);
    // save() may drop a line, which can move the replaced text; undo then
    // falls back to the unique-occurrence rule rather than a wrong offset.
    const stillThere = replaced.starts.every(
      (s) => chunk.content.slice(s, s + after.length) === after,
    );
    return { chunk, starts: stillThere ? replaced.starts : [] };
  }

  async createOverride(
    conversationId: string,
    chunkId: string,
    before: string,
    after: string,
  ): Promise<ChunkOverride> {
    const { override } = await grpcCall(() =>
      this.chunkServiceClient.createChunkOverride({
        conversationId,
        chunkId,
        before,
        after,
      }),
    );
    return override!;
  }

  async listOverrides(
    conversationId: string,
    chunkIds: string[] = [],
  ): Promise<ChunkOverride[]> {
    if (!conversationId) return [];
    const { items } = await grpcCall(() =>
      this.chunkServiceClient.listChunkOverrides({ conversationId, chunkIds }),
    );
    return items ?? [];
  }

  async deleteOverride(conversationId: string, id: string): Promise<void> {
    await grpcCall(() =>
      this.chunkServiceClient.deleteChunkOverride({ conversationId, id }),
    );
  }

  /**
   * Re-embeds and stores corrected text, so vector search finds it; full-text
   * search follows automatically. A "Transcript: low confidence" line is
   * dropped: a person has now checked the text. With `expectedContent`, the
   * service layer refuses the update (409) if the chunk changed meanwhile.
   */
  private async save(
    current: Chunk,
    raw: string,
    expectedContent = '',
  ): Promise<Chunk> {
    const content = raw
      .split('\n')
      .filter((line) => line.trim() !== LOW_CONFIDENCE_LINE)
      .join('\n')
      .trim();
    if (!content) throw new BadRequestException('content must not be empty');
    if (content.length > MAX_CONTENT_LENGTH)
      throw new BadRequestException(
        `content is longer than ${MAX_CONTENT_LENGTH} characters`,
      );

    // Embedded the same way as at ingestion: file name, then content.
    const filename = await this.filenameOf(current.documentId);
    const [embedding] = await this.ollama.embedDocuments([
      embeddingInput(filename, content),
    ]);
    const { chunk } = await grpcCall(() =>
      this.chunkServiceClient.updateChunk({
        id: current.id,
        content,
        tokenCount: countTokens(content),
        embedding,
        expectedContent,
      }),
    );
    return chunk!;
  }

  private async filenameOf(documentId: string): Promise<string> {
    const { document } = await grpcCall(() =>
      this.documentServiceClient.getDocument({ id: documentId }),
    );
    return document?.filename ?? '';
  }
}
