import { Chunk } from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';

/** Chunk as sent to the browser: the on-disk frame path becomes a URL under the API base. */
export function toChunkView(c: Chunk) {
  const { framePath, ...rest } = c;
  return { ...rest, frameUrl: framePath ? `/frames/${c.id}` : null };
}

export type ChunkView = ReturnType<typeof toChunkView>;
