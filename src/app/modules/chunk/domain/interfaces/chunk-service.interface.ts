import {
  Chunk,
  ChunkInput,
  SearchHit,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
import { SearchChunksRequest } from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_service';

/** Chunks in the service layer's knowledge domain. Failures surface as HttpExceptions. */
export abstract class IChunkService {
  /** 404 when it does not exist. */
  abstract getChunk(id: string): Promise<Chunk>;

  /** Every chunk of a document (all pages), in order. */
  abstract listChunks(documentId: string): Promise<Chunk[]>;

  /** Replaces the document's chunks; returns how many were stored. */
  abstract createChunks(
    documentId: string,
    chunks: ChunkInput[],
  ): Promise<number>;

  /** Hybrid search (vector + full text, RRF). */
  abstract searchChunks(request: SearchChunksRequest): Promise<SearchHit[]>;

  /**
   * Replaces a chunk's text with the user's correction: re-embeds it, drops a
   * "Transcript: low confidence" line, and marks it edited. 400 when empty or too long.
   */
  abstract correctChunk(id: string, content: string): Promise<Chunk>;

  /**
   * Applies a correction confirmed in chat: replaces every occurrence of
   * `before` with `after`. 409 when `before` is no longer in the chunk.
   */
  abstract replaceInChunk(
    id: string,
    before: string,
    after: string,
  ): Promise<Chunk>;
}
