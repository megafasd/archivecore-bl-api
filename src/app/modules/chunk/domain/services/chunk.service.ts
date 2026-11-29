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
  SearchHit,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
import {
  CHUNK_SERVICE_NAME,
  ChunkServiceClient,
  SearchChunksRequest,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_service';
import { KNOWLEDGE_GRPC_SERVICE } from 'src/app/common/constants/grpc.constants';
import { collectAllPages, grpcCall } from 'src/app/common/utils/grpc-call.util';
import { countTokens } from 'src/app/common/utils/token-count.util';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { LOW_CONFIDENCE_LINE } from 'src/app/modules/ingestion/domain/utils/confidence.util';
import { IChunkService } from '../interfaces/chunk-service.interface';

/** Generous upper bound: a chunk is ~400 tokens, a correction may add a little. */
export const MAX_CONTENT_LENGTH = 8000;

@Injectable()
export class ChunkService extends IChunkService implements OnModuleInit {
  private chunkServiceClient: ChunkServiceClient;

  constructor(
    @Inject(KNOWLEDGE_GRPC_SERVICE) private readonly clientGrpc: ClientGrpc,
    private readonly ollama: OllamaService,
  ) {
    super();
  }

  onModuleInit() {
    this.chunkServiceClient =
      this.clientGrpc.getService<ChunkServiceClient>(CHUNK_SERVICE_NAME);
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

  correctChunk(id: string, content: string): Promise<Chunk> {
    return this.save(id, content);
  }

  async replaceInChunk(
    id: string,
    before: string,
    after: string,
  ): Promise<Chunk> {
    const chunk = await this.getChunk(id);
    if (!chunk.content.includes(before))
      throw new ConflictException(
        'This text is no longer in the chunk; it may have been corrected already.',
      );
    return this.save(id, chunk.content.split(before).join(after));
  }

  /**
   * Re-embeds and stores corrected text, so vector search finds it; full-text
   * search follows automatically. A "Transcript: low confidence" line is
   * dropped: a person has now checked the text.
   */
  private async save(id: string, raw: string): Promise<Chunk> {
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

    const [embedding] = await this.ollama.embedDocuments([content]);
    const { chunk } = await grpcCall(() =>
      this.chunkServiceClient.updateChunk({
        id,
        content,
        tokenCount: countTokens(content),
        embedding,
      }),
    );
    return chunk!;
  }
}
