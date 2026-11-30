import type { KeptBy } from './views.util';

/**
 * Which retrieved chunks count as relevant to the question.
 *
 * - Chunks of a file the user points at always count (similarity cannot tell
 *   "summarize this file" from an unrelated question) and come first.
 * - With reranker scores, another chunk counts when the cross-encoder scores
 *   it at least `rerankMinScore`, best first; and, before those, a top
 *   `keywordKeep` full-text match holding a code of the question (a term with
 *   a digit), whatever its score.
 * - Without them (reranker off or down), it counts when its cosine similarity
 *   clears `minSimilarity`, or when it is among the best `keywordKeep`
 *   full-text matches *and* contains a distinctive term of the question (a
 *   code, a number, a name: see distinctiveTerms). That second test keeps
 *   exact names, codes and ids, which full-text search finds but whose
 *   embeddings can sit under the cutoff. A full-text rank alone is not
 *   enough: the keyword query ORs every word, so an unrelated question
 *   ("boiling point of water at sea level") ranks any chunk that says
 *   "water" or "sea" first.
 */

export interface Scored {
  chunk?: { id: string; content?: string };
  similarity: number;
  /** 1-based rank in the full-text candidates, 0 when not among them. */
  textRank: number;
}

export interface RelevanceOptions {
  minSimilarity: number;
  keywordKeep: number;
  /**
   * Distinctive terms of the question (distinctiveTerms); a keyword-only hit
   * must contain one. Empty: no hit is kept on its full-text rank alone.
   */
  keywordTerms?: string[];
  /** Cross-encoder scores by chunk id; null when the hits were not reranked. */
  rerank: Map<string, number> | null;
  rerankMinScore: number;
  /** Most non-focus chunks to keep. */
  topK: number;
}

export interface Relevant<T extends Scored> {
  /** In prompt order: in-scope chunks first, then the others that count. */
  relevant: T[];
  /** Chunk ids that came from the in-scope files. */
  focusIds: Set<string>;
  /** Every hit seen, once each (for the retrieval panel). */
  all: T[];
  /** Why each relevant chunk counted. */
  keptBy: Map<string, KeptBy>;
}

const idOf = (h: Scored) => h.chunk?.id ?? '';

export function selectRelevant<T extends Scored>(
  hits: T[],
  focusHits: T[],
  opts: RelevanceOptions,
): Relevant<T> {
  const focusIds = new Set(focusHits.map(idOf));
  const keptBy = new Map<string, KeptBy>();
  for (const id of focusIds) keptBy.set(id, 'focus');

  let others = dedupe(hits).filter((h) => !focusIds.has(idOf(h)));
  const { rerank } = opts;
  let kept: T[] = [];
  const containsAny = (terms: string[]) => (h: T) => {
    const text = ` ${normalized(h.chunk?.content ?? '')} `;
    return terms.some((t) => text.includes(` ${t} `));
  };
  const isTopKeyword = (h: T) =>
    h.textRank >= 1 && h.textRank <= opts.keywordKeep;
  if (rerank) {
    const score = (h: T) => rerank.get(idOf(h)) ?? -Infinity;
    others = [...others].sort((a, b) => score(b) - score(a));
    // A code the question names (GEN-50917, INV-55120: a term with a digit)
    // in a top full-text match is kept whatever its score, and first: the
    // cross-encoder scores the whole chunk, and one sentence holding the code
    // in a chunk about other things scored 0.047 (the sentence alone: 0.999).
    // Only codes: names and acronyms ("March", "NASA") would let in the stray
    // excerpts the reranker exists to drop.
    const codes = (opts.keywordTerms ?? [])
      .filter((t) => /\p{N}/u.test(t))
      .map(normalized)
      .filter(Boolean);
    const hasCode = containsAny(codes);
    const byCode: T[] = [];
    for (const h of others) {
      if (codes.length && isTopKeyword(h) && hasCode(h)) {
        byCode.push(h);
        keptBy.set(idOf(h), 'keyword');
      } else if (score(h) >= opts.rerankMinScore) {
        kept.push(h);
        keptBy.set(idOf(h), 'rerank');
      }
    }
    kept = [...byCode, ...kept];
  } else {
    const hasTerm = containsAny(
      (opts.keywordTerms ?? []).map(normalized).filter(Boolean),
    );
    for (const h of others) {
      if (h.similarity >= opts.minSimilarity) {
        kept.push(h);
        keptBy.set(idOf(h), 'similarity');
      } else if (isTopKeyword(h) && hasTerm(h)) {
        kept.push(h);
        keptBy.set(idOf(h), 'keyword');
      }
    }
  }
  const top = kept.slice(0, Math.max(0, opts.topK));
  for (const h of kept.slice(top.length)) keptBy.delete(idOf(h));

  return {
    relevant: [...focusHits, ...top],
    focusIds,
    all: [...focusHits, ...others],
    keptBy,
  };
}

/** Lowercase words separated by single spaces, for whole-word matching. */
const normalized = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Capitalized words that are not names, even mid-sentence. */
const NOT_NAMES = new Set(['i', 'im', 'ive', 'id', 'ok', 'okay']);

/**
 * Terms specific enough that finding them verbatim in a chunk means
 * something: anything with a digit (ZX-4471, 7319, Q3), anything with two or
 * more capitals (HERON, NASA), and a capitalized word that does not start a
 * sentence (Zorblax, Kessrow). Ordinary words never qualify, whatever their
 * full-text rank.
 */
export function distinctiveTerms(...texts: string[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    const tokens = text.split(/\s+/).filter(Boolean);
    tokens.forEach((raw, i) => {
      const token = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (token.length < 2 || NOT_NAMES.has(token.toLowerCase())) return;
      const startsSentence = i === 0 || /[.!?:]["')\]]*$/.test(tokens[i - 1]);
      const capitals = (token.match(/\p{Lu}/gu) ?? []).length;
      if (
        /\p{N}/u.test(token) ||
        capitals >= 2 ||
        (capitals === 1 && /^\p{Lu}/u.test(token) && !startsSentence)
      )
        out.add(token);
    });
  }
  return [...out];
}

/** Label words of stored chunks ("Speech:", "On screen:"), never evidence. */
const CHUNK_LABELS = new Set([
  'speech',
  'delivery',
  'tone',
  'on',
  'screen',
  'file',
  'page',
]);

const comparable = (text: string) =>
  ` ${text
    .toLowerCase()
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')} `;

/**
 * True when the answer repeats a distinctive term of the chunk (a number, a
 * code or a name: "23.75", "ZX482", "Augustin"). Used only for an answer that
 * wrote no [n] at all, which a small model often does (24 of 76 grounded
 * answers in the 2026-11-30 QA run): the chunks it drew on are then marked
 * cited, instead of every chunk it was given. Post-hoc attribution, as in
 * the citation literature; ordinary words never count.
 */
export function answerSupports(answer: string, chunk: string): boolean {
  const text = comparable(answer);
  return distinctiveTerms(chunk).some((term) => {
    const t = comparable(term).trim().replace(/\.+$/, '');
    if (t.length < 2 || CHUNK_LABELS.has(t)) return false;
    return text.includes(` ${t} `) || text.includes(` ${t}. `);
  });
}

/** Files listed in the no-excerpt note, at most. */
export const MAX_MENTIONED_FILES = 3;

/**
 * Reranker score a chunk holding the term needs before its file counts as
 * mentioning it. A card statement holds everyday names in passing (its
 * address: "MUNTINLUPA … PHILIPPINES"; merchants: Lazada, Grab, Unilever), and
 * without this a question about cheese "in the Philippines" was told the
 * statement mentions the Philippines. Cross-encoder scores (File: line +
 * passage), 2026-11-30:
 *   private names, should mention: Glimmerfax 0.0019-0.88, Pelican 0.057-1.0,
 *     Delphine Osei 0.13-0.97, Tullymore (one sentence of a long chunk)
 *     0.0010-0.036
 *   in passing, should not: Kesong Puti 0.000015, Philippines cheese 0.000028,
 *     Alabang Sunday 0.000079, Muntinlupa Sunday 0.00038; Unilever, Popeyes,
 *     Grab, Shopee, Nestle, the Philippine capital 0.00002-0.0004
 * The cut sits between 0.00038 and 0.0010. Still above it (accepted, the
 * answers stay right): Lazada 0.045, NASA 0.010, Manila 0.0021. A cosine floor
 * was tried first and does not separate (Delphine Osei 0.404, Alabang 0.533).
 */
export const MENTION_MIN_RERANK = 6e-4;

/** A file that mentions a distinctive term of the question. */
export interface Mention {
  filename: string;
  /** The question's terms found in the file, as the question wrote them. */
  terms: string[];
}

/**
 * Files whose candidate chunks (or names) mention a distinctive term of the
 * question, though none of them passed the relevance gate: "Glimmerfax" is in
 * the handbook, which says nothing about dental insurance. Without this the
 * model is told nothing relevant was shared, takes the name for one it has
 * never heard of, and may call it fictional. Whole words, ignoring case; one
 * entry per file, in candidate order (best first), at most `max`.
 *
 * Only a chunk the reranker scored at least MENTION_MIN_RERANK counts: a name
 * a file holds in passing is not what the file is about. Without a score (the
 * reranker off or down) nothing counts, so no file is claimed to mention it.
 */
export function mentionedFiles(
  terms: string[],
  candidates: { filename: string; content: string; score: number | null }[],
  max = MAX_MENTIONED_FILES,
): Mention[] {
  const needles = terms
    .map((t) => ({ term: t, needle: ` ${normalized(t)} ` }))
    .filter((n) => n.needle.trim());
  if (needles.length === 0) return [];
  const byFile = new Map<string, Set<string>>();
  for (const c of candidates) {
    if (c.score === null || c.score < MENTION_MIN_RERANK) continue;
    const text = ` ${normalized(c.filename)} ${normalized(c.content)} `;
    const found = needles.filter((n) => text.includes(n.needle));
    if (found.length === 0) continue;
    if (!byFile.has(c.filename)) {
      if (byFile.size >= max) continue;
      byFile.set(c.filename, new Set());
    }
    for (const f of found) byFile.get(c.filename)!.add(f.term);
  }
  return [...byFile].map(([filename, t]) => ({ filename, terms: [...t] }));
}

/** Each chunk once, first occurrence wins. */
function dedupe<T extends Scored>(hits: T[]): T[] {
  const seen = new Set<string>();
  return hits.filter((h) => {
    const id = idOf(h);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export interface RankedHit extends Scored {
  vectorRank: number;
  rrfScore: number;
}

/**
 * Re-querying: merges the hits of several searches for the same question (the
 * router's rewrite and the message as typed) with Reciprocal Rank Fusion over
 * their positions. A chunk found by several searches keeps its best
 * similarity and its best (lowest non-zero) ranks.
 */
export function fuseHitLists<T extends RankedHit>(lists: T[][], k = 60): T[] {
  const byId = new Map<string, { hit: T; score: number; order: number }>();
  let order = 0;
  for (const list of lists) {
    list.forEach((h, position) => {
      const id = idOf(h);
      const add = 1 / (k + position + 1);
      const entry = byId.get(id);
      if (!entry) {
        byId.set(id, { hit: { ...h }, score: add, order: order++ });
        return;
      }
      entry.score += add;
      entry.hit = {
        ...entry.hit,
        similarity: Math.max(entry.hit.similarity, h.similarity),
        vectorRank: bestRank(entry.hit.vectorRank, h.vectorRank),
        textRank: bestRank(entry.hit.textRank, h.textRank),
        rrfScore: Math.max(entry.hit.rrfScore, h.rrfScore),
      };
    });
  }
  return [...byId.values()]
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map((e) => e.hit);
}

/** The better of two 1-based ranks, where 0 means absent. */
const bestRank = (a: number, b: number) =>
  a === 0 ? b : b === 0 ? a : Math.min(a, b);
