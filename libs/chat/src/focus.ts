/**
 * Files the user points at: sent with the current message, or named by a
 * follow-up ("summarize this file"). Their best chunks skip the similarity
 * cutoff, because similarity cannot tell "summarize this file" (0.29) from
 * an unrelated "write a haiku" (0.36) in the measurements; the message can.
 */

/** Chunks per in-scope file search; enough for an answer, cheap on the budget. */
export const FOCUS_TOP_K = 3;

export interface Scored {
  chunk?: { id: string };
  similarity: number;
}

export interface MergedHits<T extends Scored> {
  /** In prompt order: in-scope chunks first, then the others that pass the cutoff. */
  relevant: T[];
  /** Chunk ids that came from the in-scope files. */
  focusIds: Set<string>;
  /** Every hit seen, once each (for the retrieval panel). */
  all: T[];
}

/**
 * Combines the ordinary search with the in-scope file search. In-scope hits
 * skip the cutoff and come first, ordinary hits keep it, and a chunk found
 * by both appears once.
 */
export function mergeWithFocus<T extends Scored>(
  hits: T[],
  focusHits: T[],
  minSimilarity: number,
): MergedHits<T> {
  const id = (h: T) => h.chunk?.id ?? '';
  const focusIds = new Set(focusHits.map(id));
  const relevant = [
    ...focusHits,
    ...hits.filter(
      (h) => !focusIds.has(id(h)) && h.similarity >= minSimilarity,
    ),
  ];
  const all = [...focusHits, ...hits.filter((h) => !focusIds.has(id(h)))];
  return { relevant, focusIds, all };
}

/** A file recently sent in this chat, offered to the condense step by name. */
export interface SentFile {
  documentId: string;
  filename: string;
}

/**
 * The newest distinct files sent with user messages, newest first. If two
 * files share a name, the newer one wins.
 */
export function recentSentFiles(
  messages: {
    role: string;
    attachments: { documentId: string; filename: string }[];
  }[],
  limit = 3,
): SentFile[] {
  const out: SentFile[] = [];
  const seen = new Set<string>();
  for (let i = messages.length - 1; i >= 0 && out.length < limit; i--) {
    if (messages[i].role !== 'user') continue;
    for (const a of messages[i].attachments) {
      if (out.length >= limit) break;
      if (seen.has(a.filename)) continue;
      seen.add(a.filename);
      out.push({ documentId: a.documentId, filename: a.filename });
    }
  }
  return out;
}

export interface Condensed {
  query: string;
  /** Document id of the sent file the message refers to, or null. */
  fileId: string | null;
}

/**
 * Reads the condense step's JSON reply. Anything unexpected falls back to the
 * raw message with no file, which is today's behaviour.
 */
export function parseCondensed(
  reply: string,
  latest: string,
  files: SentFile[],
): Condensed {
  try {
    const parsed = JSON.parse(reply) as { query?: unknown; file?: unknown };
    const query =
      typeof parsed.query === 'string' && parsed.query.trim()
        ? parsed.query.trim().replace(/^["']|["']$/g, '')
        : latest;
    const file =
      typeof parsed.file === 'string'
        ? files.find((f) => f.filename === parsed.file)
        : undefined;
    return { query, fileId: file?.documentId ?? null };
  } catch {
    return { query: latest, fileId: null };
  }
}
