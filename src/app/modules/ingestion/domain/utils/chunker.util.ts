import { decode, encode } from 'gpt-tokenizer';
import { countTokens } from 'src/app/common/utils/token-count.util';

export interface ChunkOptions {
  /** Upper bound on tokens per chunk. */
  maxTokens: number;
  /** Tokens repeated from the end of one chunk at the start of the next. */
  overlapTokens: number;
}

export interface TextChunk {
  content: string;
  tokenCount: number;
}

/**
 * Split points from coarsest to finest. Every separator stays attached to the
 * piece before it, so concatenating the pieces reproduces the input exactly.
 */
const SEPARATORS: RegExp[] = [
  /(?<=\n\n)/, // paragraphs
  /(?<=\n)/, // lines
  /(?<=[.!?]\s+)(?=\S)/, // sentences
  /(?<=\s)(?=\S)/, // words
];

/**
 * Recursive token-aware chunking.
 *
 * 1. Break the text into small pieces (paragraphs, then lines, sentences, words,
 *    and finally raw token slices) until each piece fits inside the overlap.
 * 2. Greedily pack consecutive pieces into chunks of at most `maxTokens`.
 * 3. Start each new chunk with the trailing pieces of the previous one, up to
 *    `overlapTokens`, so a fact that straddles a boundary is found from either side.
 */
export function chunkText(text: string, opts: ChunkOptions): TextChunk[] {
  if (opts.overlapTokens >= opts.maxTokens) {
    throw new Error('overlapTokens must be smaller than maxTokens');
  }
  const normalized = normalize(text);
  if (!normalized) return [];

  // Pieces must fit in the overlap to be carried over; with no overlap they only need to fit in a chunk.
  const pieceLimit =
    opts.overlapTokens > 0 ? opts.overlapTokens : opts.maxTokens;
  const pieces = split(normalized, 0, pieceLimit).map((p) => ({
    text: p,
    tokens: countTokens(p),
  }));

  const chunks: TextChunk[] = [];
  const window: typeof pieces = [];
  let windowTokens = 0;

  const emit = () => {
    const content = window
      .map((p) => p.text)
      .join('')
      .trim();
    if (content) chunks.push({ content, tokenCount: countTokens(content) });
  };

  for (const piece of pieces) {
    if (windowTokens + piece.tokens > opts.maxTokens && window.length > 0) {
      emit();
      // Keep the tail of the window as overlap, while leaving room for this piece.
      while (
        window.length > 0 &&
        (windowTokens > opts.overlapTokens ||
          windowTokens + piece.tokens > opts.maxTokens)
      ) {
        windowTokens -= window.shift()!.tokens;
      }
    }
    window.push(piece);
    windowTokens += piece.tokens;
  }
  emit();
  return chunks;
}

function normalize(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function split(text: string, level: number, limit: number): string[] {
  if (countTokens(text) <= limit) return [text];
  if (level >= SEPARATORS.length) return sliceByTokens(text, limit);
  return text
    .split(SEPARATORS[level])
    .filter((p) => p.length > 0)
    .flatMap((p) => split(p, level + 1, limit));
}

/** Last resort for a single run of text with no separators (e.g. a long URL). */
function sliceByTokens(text: string, limit: number): string[] {
  const ids = encode(text);
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += limit)
    out.push(decode(ids.slice(i, i + limit)));
  return out;
}
