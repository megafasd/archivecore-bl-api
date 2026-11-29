import {
  Chunk,
  ChunkInput,
  ChunkOverride,
  SearchHit,
} from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
import { SearchChunksRequest } from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_service';

/** A chunk after a correction, and where each replacement now starts (for an exact undo). */
export interface ReplacedChunk {
  chunk: Chunk;
  /** Empty when the positions could not be kept exact; undo then needs a unique match. */
  starts: number[];
}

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
   * Applies a correction: replaces `before` with `after` at exactly the given
   * offsets, or at its only occurrence when none are given. 409 when the text
   * is no longer there, is ambiguous, or the chunk changed meanwhile.
   */
  abstract replaceInChunk(
    id: string,
    before: string,
    after: string,
    starts?: number[],
  ): Promise<ReplacedChunk>;

  /**
   * A correction that only `conversationId` reads into the chunk, at prompt
   * time; the chunk itself is untouched (used for library files).
   */
  abstract createOverride(
    conversationId: string,
    chunkId: string,
    before: string,
    after: string,
  ): Promise<ChunkOverride>;

  /** The conversation's overrides, optionally only for some chunks. */
  abstract listOverrides(
    conversationId: string,
    chunkIds?: string[],
  ): Promise<ChunkOverride[]>;

  /** 404 when the conversation has no such override. */
  abstract deleteOverride(conversationId: string, id: string): Promise<void>;
}
