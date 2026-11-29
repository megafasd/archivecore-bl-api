import type { InventoryItem } from './prompt-builder.util';

/** Follow-up suggestions shown under an answer. */
export const MAX_SUGGESTIONS = 3;
/** Longer suggestions do not fit a chip; they are dropped rather than cut. */
export const MAX_SUGGESTION_CHARS = 80;
/** Earlier questions shown to the model (and checked against), newest first. */
export const MAX_ASKED_BEFORE = 5;

/**
 * A suggestion this close (cosine, qwen3-embedding:0.6b) to a question already
 * asked, or to a suggestion already kept, is the same question reworded.
 * "This song" is resolved by comparing against the router's standalone query
 * too ("what is this song about?" -> "what is Paper Lantern about?").
 * Measured on real chats (standalone forms, no filenames appended):
 *   same question:      0.615 0.699 0.782 0.852 0.889 0.914 0.931 0.936
 *   different question: 0.396 0.415 0.473 0.512 0.523 0.560 0.568 0.602 0.653
 * The groups overlap, so the cut favours keeping good suggestions: at 0.75 no
 * different question is dropped, and every restatement of "what is X about" /
 * "summarize X" (0.78-0.91) is. Looser rewordings are left to the prompt rule.
 * (Appending the cited filenames to asked questions was tried and rejected: it
 * made any question about the same file look like a duplicate, up to 0.78.)
 */
export const SUGGESTION_DUPLICATE_SIMILARITY = 0.75;

/**
 * Cosine alone cannot tell "same subject" from "same question": "What time does
 * the weekly sync start?" scores 0.911 against "where is the weekly sync?" (a
 * different question), "Can you summarize Paper Lantern?" only 0.782 against
 * "Summarize Paper Lantern.mp3." (the same one). So between
 * SUGGESTION_DUPLICATE_SIMILARITY and this value a suggestion counts as a
 * duplicate only if it asks for nothing new (`newContentWords` is empty); at or
 * above it, the wording is near-identical and it is dropped outright.
 */
export const SUGGESTION_SAME_ALWAYS = 0.93;

/** Words that carry no subject: question words, auxiliaries, pronouns, fillers. */
const STOPWORDS = new Set(
  (
    'a an the this that these those it its is are was were be been being am do does did done ' +
    'have has had can could will would shall should may might must what which who whom whose ' +
    'when where why how there here of in on at to for from by with about as into over under ' +
    'and or but if than then so not no yes any some all each every me my mine you your yours ' +
    'we our us they their them he him his she her i also just only very really much many more ' +
    'most true actual actually please tell explain describe say says said mean means meant ' +
    'like get gets got give find know let'
  ).split(' '),
);

/** Nouns that only name what kind of item it is ("the song X" = "X"). */
const ITEM_NOUNS = new Set(
  'song songs file files recording recordings audio video videos document documents track tracks item items clip clips note notes text'.split(
    ' ',
  ),
);

/** Light stemming, enough for "feel"/"feeling", "carry"/"carried", "leads"/"lead". */
function stem(word: string): string {
  for (const suffix of ['ing', 'ied', 'ies', 'ed', 'es', 'ly', 's']) {
    if (word.length > suffix.length + 2 && word.endsWith(suffix)) {
      const root = word.slice(0, -suffix.length);
      return suffix === 'ied' || suffix === 'ies' ? `${root}y` : root;
    }
  }
  return word;
}

function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(
        /\.(mp3|wav|m4a|ogg|flac|aac|mp4|mov|mkv|webm|avi|txt|md|markdown|pdf)\b/g,
        ' ',
      )
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .split(' ')
      // Single letters too (the "s" of "narrator's"); numbers stay.
      .filter(
        (w) =>
          (w.length > 1 || /\d/.test(w)) &&
          !STOPWORDS.has(w) &&
          !ITEM_NOUNS.has(w),
      )
      .map(stem),
  );
}

/**
 * What a suggestion asks for beyond a question already asked: its subject words
 * (no question words, fillers or item-kind nouns, lightly stemmed) that the
 * asked question does not have. Empty means it asks the same thing again.
 */
export function newContentWords(suggestion: string, asked: string): string[] {
  const known = contentWords(asked);
  return [...contentWords(suggestion)].filter((w) => !known.has(w));
}

/**
 * Follow-ups must be about what the items say or show, never about the archive
 * list itself (the user asked for that). A candidate this close (cosine) to one
 * of the anchors below is dropped. Best similarity to an anchor, measured:
 *   archive questions: 0.559 0.648 0.709 0.719 0.741 0.752 0.762 0.798 0.805 0.815
 *   content follow-ups: 0.319 .. 0.507, plus two that name "files"/"recordings"
 *     but ask about content: "Which files mention leave?" 0.626 and "Does any
 *     recording mention the launch date?" 0.628
 * 0.65 keeps every content follow-up and drops 8 of the 10 archive questions;
 * the two below it ("Show me all my audio files" 0.648, "What else have I
 * shared besides this song?" 0.559) are left to the prompt rule. Losing a good
 * follow-up is the worse mistake, so the cut sits above the content group.
 */
export const ARCHIVE_QUESTION_SIMILARITY = 0.65;

/** What "a question about the archive list" looks like, for the filter above. */
export const ARCHIVE_QUESTIONS = [
  'What files have I uploaded?',
  'What else is in the archive?',
  'How many items do I have?',
  'What kinds of files are there?',
  'List everything I have shared.',
  'Which recordings do I have?',
];

export const SUGGESTIONS_PROMPT = `Suggest ${MAX_SUGGESTIONS} short follow-up questions the user might ask next.
Rules:
- Each must be answerable from the excerpts shown.
- Never suggest something already asked, even with different words or with the item's title. Each suggestion must go further: a specific detail, a related point, or a comparison.
- Under 60 characters each, phrased as the user would type them, in the user's language.
- Never ask about the collection itself (which items exist, how many, what kinds, what else there is, what was uploaded or shared); ask only about what the items say or show.
- Only name items that appear in the excerpts or the conversation.
- Refer to an item by its filename when you name it.
Reply as JSON: {"suggestions": ["...", "...", "..."]}.`;

/**
 * Follow-ups for an answer that used none of the user's files (general
 * questions, small talk, creative writing). Before, such answers got no
 * suggestions and the chips stayed on the generic starters chat after chat.
 * Measured against qwen3.5:4b (8 conversations, 3 runs): on-topic follow-ups
 * for questions, none for a chat that is only "hello"; after "thanks" in a
 * chat with a topic, it carries the topic on. Repeats of asked questions are
 * left to dropNearDuplicates, as for SUGGESTIONS_PROMPT.
 */
export const CONVERSATION_SUGGESTIONS_PROMPT = `Suggest ${MAX_SUGGESTIONS} short follow-up questions the user might ask next, continuing the topic of the conversation.
Rules:
- Each must be answerable from general knowledge.
- Never suggest something already asked, even with different words. Each suggestion must go further: a specific detail, a related point, or a next step.
- Under 60 characters each, phrased as the user would type them, in the user's language.
- Never mention the user's files, uploads, documents or collection.
- If the conversation is only greetings, thanks or small talk, reply with an empty list.
Reply as JSON: {"suggestions": ["...", "...", "..."]}.`;

/**
 * A follow-up about the user's files, uploads or data. Without excerpts the
 * conversation never touched them, so such a suggestion is dropped: asked to
 * stay quiet after "hello", the model still offered "How can I help you with
 * your documents?" (the greeting's answer had offered help with files).
 */
// "your documents", "the files", "your data", or words always about storage;
// not the verb in "How do I file a claim?".
const ABOUT_FILES =
  /\b(your|my|the|these|those|uploaded|shared)\s+(files?|documents?|uploads?|attachments?|recordings?|data|material|notes|items|collection|archive)\b|\b(upload|uploads|uploaded|attachments?|archive)\b/i;
export function aboutFiles(suggestion: string): boolean {
  return ABOUT_FILES.test(suggestion);
}

/** JSON schema for Ollama structured output. */
export const SUGGESTIONS_FORMAT = {
  type: 'object',
  properties: {
    suggestions: { type: 'array', items: { type: 'string' } },
  },
  required: ['suggestions'],
};

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Reads the model's reply. Drops anything unusable (not a string, empty, too
 * long, word-for-word one of the asked questions, duplicates); bad JSON gives
 * no suggestions. Reworded repeats are caught later by `dropNearDuplicates`.
 */
export function parseSuggestions(reply: string, asked: string[]): string[] {
  let raw: unknown;
  try {
    raw = (JSON.parse(reply) as { suggestions?: unknown }).suggestions;
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const seen = new Set(asked.map(norm));
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const text = item.trim().replace(/^["']|["']$/g, '');
    if (!text || text.length > MAX_SUGGESTION_CHARS || seen.has(norm(text)))
      continue;
    seen.add(norm(text));
    out.push(text);
  }
  return out;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export type DropReason = 'duplicate' | 'archive';

/**
 * Keeps candidates, in order, that are neither the same question as an asked
 * one or a candidate already kept (`threshold`), nor a question about the
 * archive list (`avoid` anchors, `avoidThreshold`), by embedding similarity.
 * One embedding call for everything.
 */
export async function dropNearDuplicates(
  candidates: string[],
  asked: string[],
  embed: (texts: string[]) => Promise<number[][]>,
  options: {
    threshold?: number;
    sameAlways?: number;
    max?: number;
    avoid?: string[];
    avoidThreshold?: number;
    /** Called for each dropped candidate, with why and what it matched (for logs). */
    onDrop?: (
      text: string,
      reason: DropReason,
      similarity: number,
      matched: string,
    ) => void;
  } = {},
): Promise<string[]> {
  const {
    threshold = SUGGESTION_DUPLICATE_SIMILARITY,
    sameAlways = SUGGESTION_SAME_ALWAYS,
    max = MAX_SUGGESTIONS,
    avoid = [],
    avoidThreshold = ARCHIVE_QUESTION_SIMILARITY,
    onDrop,
  } = options;
  if (candidates.length === 0) return [];
  const vectors = await embed([...asked, ...avoid, ...candidates]);
  const against = vectors.slice(0, asked.length);
  const labels = [...asked];
  const anchors = vectors.slice(asked.length, asked.length + avoid.length);
  const best = (vs: number[][], v: number[]) =>
    vs.reduce(
      (b, a, j) => {
        const sim = cosine(a, v);
        return sim > b.sim ? { sim, at: j } : b;
      },
      { sim: -1, at: -1 },
    );
  const kept: string[] = [];
  candidates.forEach((text, i) => {
    if (kept.length >= max) return;
    const v = vectors[asked.length + avoid.length + i];
    const archive = best(anchors, v);
    if (archive.at >= 0 && archive.sim >= avoidThreshold) {
      onDrop?.(text, 'archive', archive.sim, avoid[archive.at]);
      return;
    }
    // A duplicate of any asked question or kept suggestion: near-identical
    // (>= sameAlways), or close (>= threshold) and asking for nothing new.
    const dup = against
      .map((a, j) => ({ sim: cosine(a, v), at: j }))
      .filter(
        ({ sim, at }) =>
          sim >= sameAlways ||
          (sim >= threshold && newContentWords(text, labels[at]).length === 0),
      )
      .sort((x, y) => y.sim - x.sim)[0];
    if (dup) {
      onDrop?.(text, 'duplicate', dup.sim, labels[dup.at]);
      return;
    }
    kept.push(text);
    against.push(v);
    labels.push(text);
  });
  return kept;
}

/** Something that looks like a filename the app accepts ("band.mp3", "Q3 notes.pdf"). */
const FILENAME =
  /[\p{L}\p{N}][\p{L}\p{N} _.()'&,-]*?\.(?:mp3|wav|m4a|ogg|flac|aac|mp4|mov|mkv|webm|avi|txt|md|markdown|pdf)\b/giu;

/**
 * Whether a suggestion names an item the chat has not referenced (sent with
 * it, or cited by its answers). Follow-ups stay within what the user brought
 * into the conversation; naming another archive item reads as the app pushing
 * content. Compared case-insensitively; a name counts as referenced when it
 * ends with one of the referenced filenames (the regex may take extra words
 * in front: "summarize band.mp3").
 */
export function namesUnreferencedItem(
  suggestion: string,
  referenced: string[],
): boolean {
  const known = referenced.map((f) => f.toLowerCase());
  return [...suggestion.matchAll(FILENAME)].some((m) => {
    const name = m[0].toLowerCase();
    // "summarize band.mp3" names band.mp3; "superband.mp3" does not.
    return !known.some(
      (k) =>
        name === k ||
        (name.endsWith(k) && /[^\p{L}\p{N}]$/u.test(name.slice(0, -k.length))),
    );
  });
}

/** Inventory answers suggest looking into the listed items; no model call needed. */
export function inventorySuggestions(items: InventoryItem[]): string[] {
  return items.slice(0, MAX_SUGGESTIONS).map((i) => `Summarize ${i.filename}`);
}

/**
 * What the suggestion call sees: the exchange, the questions already asked
 * (newest first) and the start of each excerpt the answer drew on.
 */
export function suggestionsContext(
  question: string,
  answer: string,
  excerpts: { filename: string; content: string }[],
  askedBefore: string[] = [],
): string {
  const list = excerpts
    .map(
      (c, i) =>
        `[${i + 1}] ${c.filename}: ${c.content.slice(0, 200).replace(/\s+/g, ' ')}`,
    )
    .join('\n');
  const asked = [question, ...askedBefore].map((q) => `- ${q}`).join('\n');
  return (
    `Question: ${question}\n\nAnswer: ${answer.slice(0, 800)}\n\n` +
    // Without excerpts (an answer from general knowledge) the conversation is all there is.
    (excerpts.length ? `Excerpts:\n${list}\n\n` : '') +
    `Already asked (do not suggest these again, even reworded):\n${asked}`
  );
}
