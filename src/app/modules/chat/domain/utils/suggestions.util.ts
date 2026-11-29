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

export const SUGGESTIONS_PROMPT = `Suggest ${MAX_SUGGESTIONS} short follow-up questions the user might ask next.
Rules:
- Each must be answerable from the excerpts shown.
- Never suggest something already asked, even with different words or with the item's title. Each suggestion must go further: a specific detail, a related point, or a comparison.
- Under 60 characters each, phrased as the user would type them, in the user's language.
- Refer to an item by its filename when you name it.
Reply as JSON: {"suggestions": ["...", "...", "..."]}.`;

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

/**
 * Keeps candidates, in order, that are not the same question as an asked one
 * or as a candidate already kept, by embedding similarity. One embedding call
 * for everything.
 */
export async function dropNearDuplicates(
  candidates: string[],
  asked: string[],
  embed: (texts: string[]) => Promise<number[][]>,
  threshold = SUGGESTION_DUPLICATE_SIMILARITY,
  max = MAX_SUGGESTIONS,
  /** Called for each dropped candidate with the text it matched (for logs). */
  onDrop?: (text: string, similarity: number, matched: string) => void,
): Promise<string[]> {
  if (candidates.length === 0) return [];
  const vectors = await embed([...asked, ...candidates]);
  const against = vectors.slice(0, asked.length);
  const labels = [...asked];
  const kept: string[] = [];
  candidates.forEach((text, i) => {
    if (kept.length >= max) return;
    const v = vectors[asked.length + i];
    const sims = against.map((a) => cosine(a, v));
    const best = sims.reduce((b, x, j) => (x > sims[b] ? j : b), 0);
    if (sims.length && sims[best] >= threshold) {
      onDrop?.(text, sims[best], labels[best]);
      return;
    }
    kept.push(text);
    against.push(v);
    labels.push(text);
  });
  return kept;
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
    `Excerpts:\n${list}\n\n` +
    `Already asked (do not suggest these again, even reworded):\n${asked}`
  );
}
