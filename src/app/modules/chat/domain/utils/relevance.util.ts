import type { KeptBy } from './views.util';

/**
 * Which retrieved chunks count as relevant to the question.
 *
 * - Chunks of a file the user points at always count (similarity cannot tell
 *   "summarize this file" from an unrelated question) and come first.
 * - With reranker scores, another chunk counts when the cross-encoder scores
 *   it at least `rerankMinScore`, best first.
 * - Without them (reranker off or down), it counts when its cosine similarity
 *   clears `minSimilarity`, or when it is among the best `keywordKeep`
 *   full-text matches. That second test keeps exact names, codes and ids,
 *   which full-text search finds but whose embeddings can sit under the cutoff.
 */

export interface Scored {
  chunk?: { id: string };
  similarity: number;
  /** 1-based rank in the full-text candidates, 0 when not among them. */
  textRank: number;
}

export interface RelevanceOptions {
  minSimilarity: number;
  keywordKeep: number;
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
  const kept: T[] = [];
  if (rerank) {
    const score = (h: T) => rerank.get(idOf(h)) ?? -Infinity;
    others = [...others].sort((a, b) => score(b) - score(a));
    for (const h of others) {
      if (score(h) >= opts.rerankMinScore) {
        kept.push(h);
        keptBy.set(idOf(h), 'rerank');
      }
    }
  } else {
    for (const h of others) {
      if (h.similarity >= opts.minSimilarity) {
        kept.push(h);
        keptBy.set(idOf(h), 'similarity');
      } else if (h.textRank >= 1 && h.textRank <= opts.keywordKeep) {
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
