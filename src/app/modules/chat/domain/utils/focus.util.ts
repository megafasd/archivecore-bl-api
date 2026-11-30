/**
 * Files the user points at: sent with the current message, or named by a
 * follow-up ("summarize this file"). Their best chunks skip the similarity
 * cutoff, because similarity cannot tell "summarize this file" (0.29) from
 * an unrelated "write a haiku" (0.36) in the measurements; the message can.
 */

/** Chunks per in-scope file search; enough for an answer, cheap on the budget. */
export const FOCUS_TOP_K = 3;

/**
 * An in-scope item with at most this many chunks goes in whole, in document
 * order, so "summarize X" sees all of X (a 6-chunk statement is ~2.4k tokens).
 * Larger items get their FOCUS_TOP_K best chunks. The prompt budget still
 * applies.
 */
export const FOCUS_WHOLE_MAX_CHUNKS = 8;

/**
 * Several in-scope files, one list each, merged round-robin: every file's
 * first chunk, then every file's second, and so on, each list keeping its own
 * order. A comparison ("Paper Lantern vs Quiet Harbor") then gets chunks
 * of both even when the prompt budget runs out early; before, larger files
 * shared one FOCUS_TOP_K search and the better-matching file took every slot.
 */
export function interleave<T>(lists: T[][]): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const list of lists) if (i < list.length) out.push(list[i]);
  }
  return out;
}

/** A file recently sent in this chat, offered to the condense step by name. */
export interface SentFile {
  documentId: string;
  filename: string;
  /** Sent with the message being answered, not an earlier one. */
  withMessage?: boolean;
}

/**
 * The files the router may pick from: those sent with this message first,
 * then the earlier ones (recentSentFiles) not of the same name. Before, only
 * earlier files were offered, so for "which song fits this picture" with a
 * photo attached the router picked an earlier photo as "this picture".
 */
export function routerFiles(
  sentNow: { documentId: string; filename: string }[],
  earlier: SentFile[],
): SentFile[] {
  const now = sentNow.map((f) => ({
    documentId: f.documentId,
    filename: f.filename,
    withMessage: true,
  }));
  const names = new Set(now.map((f) => f.filename));
  return [...now, ...earlier.filter((f) => !names.has(f.filename))];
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

/**
 * True when the last answer came from general knowledge: no excerpt went into
 * it (no citations, used or not, were stored) and it names none of the chat's
 * items (an inventory answer has no citations but lists the items).
 *
 * After such an answer, "can you explain that more simply?" means that answer.
 * The router used to take "that" for the file sent earlier, and the file's
 * chunks, as a pointed-at file, skipped the relevance cutoff: 15 of 19 chats
 * in the 2026-11-30 QA run answered about the file instead.
 */
export function answeredWithoutFiles(
  lastAnswer: { citations: unknown[]; content: string } | undefined,
  itemNames: string[],
): boolean {
  if (!lastAnswer || lastAnswer.citations.length > 0) return false;
  const content = lastAnswer.content.toLowerCase();
  return !itemNames.some((name) => {
    const full = name.toLowerCase();
    const stem = full.replace(/\.[^.]+$/, '');
    return (
      content.includes(full) || (stem.length >= 4 && content.includes(stem))
    );
  });
}

/**
 * Words with which a message points at something the user shared ("the
 * photo", "my recording", "the file I sent"). Wider is safer: a match keeps
 * the router's file pick, which is how every message was handled before.
 */
const FILE_WORDS =
  /\b(files?|documents?|docs?|pdfs?|attachments?|attached|uploads?|uploaded|sent|shared|recordings?|audio|voice ?(notes?|memos?|mails?)|voicemails?|podcasts?|clips?|songs?|tracks?|lyrics|videos?|movies?|images?|pictures?|pics?|photos?|screenshots?|scans?|slides?|pages?|transcripts?|spreadsheets?|sheets?|notes?)\b/i;

export function pointsAtFile(text: string): boolean {
  return FILE_WORDS.test(text);
}

/**
 * Which retriever answers a message: hybrid search over the content, a
 * structured lookup of what the user has shared, or none.
 */
export const ROUTES = ['content', 'inventory', 'general'] as const;
export type Route = (typeof ROUTES)[number];

export interface Condensed {
  /** The router's choice; 'content' (today's pipeline) when unsure. */
  route: Route;
  query: string;
  /** Document id of the sent file the message refers to, or null. */
  fileId: string | null;
  /** The user corrected what a file says: the misheard words and the right ones. */
  correction: { wrong: string; right: string } | null;
  /** A fact the user stated about a file, as a short note ("Artist: Ivo Brandt"). */
  fact: string | null;
}

const NONE: Omit<Condensed, 'query'> = {
  route: 'content',
  fileId: null,
  correction: null,
  fact: null,
};

/**
 * Reads the condense step's JSON reply. Anything unexpected falls back to the
 * raw message with no file, which is today's behaviour.
 */
/** Lowercase words only, for comparing phrases loosely. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * A fact must come from the user's message: its value ("Ivo Brandt" in
 * "Artist: Ivo Brandt") appears there. Drops facts the model invents.
 */
function grounded(fact: string, latest: string): boolean {
  const value = plain(fact.slice(fact.lastIndexOf(':') + 1));
  return value !== '' && plain(latest).includes(value);
}

export function parseCondensed(
  reply: string,
  latest: string,
  files: SentFile[],
): Condensed {
  try {
    const parsed = JSON.parse(reply) as {
      route?: unknown;
      corrects_file?: unknown;
      query?: unknown;
      file?: unknown;
      wrong?: unknown;
      right?: unknown;
      fact?: unknown;
    };
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const query =
      typeof parsed.query === 'string' && parsed.query.trim()
        ? parsed.query.trim().replace(/^["']|["']$/g, '')
        : latest;
    const file =
      typeof parsed.file === 'string'
        ? files.find((f) => f.filename === parsed.file)
        : undefined;
    const right = str(parsed.right);
    const fact = str(parsed.fact);
    const route = ROUTES.find((r) => r === parsed.route) ?? 'content';
    return {
      route,
      query,
      fileId: file?.documentId ?? null,
      // A correction needs at least the right wording; the wrong one can be inferred.
      // The user wrote the corrected wording, so it must be in their message: this
      // drops a correction the model copied from an earlier turn.
      correction:
        right &&
        parsed.corrects_file !== false &&
        plain(latest).includes(plain(right))
          ? { wrong: str(parsed.wrong), right }
          : null,
      fact:
        fact && fact.toLowerCase() !== 'none' && grounded(fact, latest)
          ? fact
          : null,
    };
  } catch {
    return { query: latest, ...NONE };
  }
}
