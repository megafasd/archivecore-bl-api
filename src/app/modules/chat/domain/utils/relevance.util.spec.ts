import { fuseHitLists, selectRelevant } from './relevance.util';

const hit = (id: string, similarity: number, textRank = 0) => ({
  chunk: { id },
  similarity,
  textRank,
});

const opts = {
  minSimilarity: 0.45,
  keywordKeep: 3,
  rerank: null,
  rerankMinScore: 0.2,
  topK: 6,
};

describe('selectRelevant without a reranker', () => {
  it('puts in-scope chunks first and lets them skip the cutoff', () => {
    const ordinary = [hit('lib-1', 0.6), hit('song-1', 0.4), hit('lib-2', 0.3)];
    const focus = [hit('song-1', 0.4), hit('song-2', 0.29)];
    const m = selectRelevant(ordinary, focus, opts);
    expect(m.relevant.map((h) => h.chunk.id)).toEqual([
      'song-1',
      'song-2',
      'lib-1',
    ]);
    expect([...m.focusIds]).toEqual(['song-1', 'song-2']);
    expect(m.keptBy.get('song-2')).toBe('focus');
    expect(m.keptBy.get('lib-1')).toBe('similarity');
  });

  it('keeps a top full-text match whose embedding is under the cutoff (exact codes)', () => {
    const m = selectRelevant(
      [hit('a', 0.5), hit('code', 0.31, 1), hit('far', 0.2, 9)],
      [],
      opts,
    );
    expect(m.relevant.map((h) => h.chunk.id)).toEqual(['a', 'code']);
    expect(m.keptBy.get('code')).toBe('keyword');
    expect(m.keptBy.has('far')).toBe(false);
  });

  it('lists every hit once for the retrieval panel', () => {
    const m = selectRelevant(
      [hit('a', 0.5), hit('b', 0.2)],
      [hit('b', 0.2)],
      opts,
    );
    expect(m.all.map((h) => h.chunk.id)).toEqual(['b', 'a']);
  });

  it('keeps at most topK chunks besides the focus ones', () => {
    const many = Array.from({ length: 9 }, (_, i) => hit(`h${i}`, 0.9));
    const m = selectRelevant(many, [hit('f', 0.1)], { ...opts, topK: 2 });
    expect(m.relevant.map((h) => h.chunk.id)).toEqual(['f', 'h0', 'h1']);
    expect(m.keptBy.has('h2')).toBe(false);
  });
});

describe('selectRelevant with reranker scores', () => {
  it('orders by score and applies the reranker cutoff instead of cosine', () => {
    const rerank = new Map([
      ['a', 0.1],
      ['b', 0.9],
      ['c', 0.5],
    ]);
    const m = selectRelevant(
      [hit('a', 0.9), hit('b', 0.2), hit('c', 0.3)],
      [],
      {
        ...opts,
        rerank,
      },
    );
    expect(m.relevant.map((h) => h.chunk.id)).toEqual(['b', 'c']);
    expect(m.keptBy.get('b')).toBe('rerank');
    expect(m.all.map((h) => h.chunk.id)).toEqual(['b', 'c', 'a']);
  });

  it('still lets focus chunks through, in their own order', () => {
    const rerank = new Map([['f2', 0.9]]);
    const m = selectRelevant([], [hit('f1', 0.1), hit('f2', 0.1)], {
      ...opts,
      rerank,
    });
    expect(m.relevant.map((h) => h.chunk.id)).toEqual(['f1', 'f2']);
  });
});

describe('fuseHitLists', () => {
  const ranked = (
    id: string,
    similarity: number,
    vectorRank: number,
    textRank: number,
  ) => ({
    ...hit(id, similarity, textRank),
    vectorRank,
    rrfScore: 0.01,
  });

  it('raises chunks both searches found and keeps their best numbers', () => {
    const fused = fuseHitLists([
      [ranked('a', 0.5, 1, 0), ranked('both', 0.4, 2, 0)],
      [ranked('both', 0.6, 5, 1), ranked('c', 0.3, 1, 0)],
    ]);
    expect(fused.map((h) => h.chunk.id)).toEqual(['both', 'a', 'c']);
    expect(fused[0]).toMatchObject({
      similarity: 0.6,
      vectorRank: 2,
      textRank: 1,
    });
  });

  it('is the identity for a single list', () => {
    const list = [ranked('x', 0.5, 1, 0), ranked('y', 0.4, 2, 0)];
    expect(fuseHitLists([list]).map((h) => h.chunk.id)).toEqual(['x', 'y']);
  });
});
