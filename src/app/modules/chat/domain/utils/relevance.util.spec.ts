import {
  answerSupports,
  distinctiveTerms,
  fuseHitLists,
  MAX_MENTIONED_FILES,
  MENTION_MIN_RERANK,
  mentionedFiles,
  selectRelevant,
} from './relevance.util';

const hit = (id: string, similarity: number, textRank = 0, content = '') => ({
  chunk: { id, content },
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

  it('keeps a top full-text match under the cutoff when it holds an exact code from the question', () => {
    const m = selectRelevant(
      [
        hit('a', 0.5),
        hit('code', 0.31, 1, 'Ticket ZX-4471 is assigned to Priya.'),
        hit('far', 0.2, 9, 'Ticket ZX-4471 again.'),
      ],
      [],
      { ...opts, keywordTerms: distinctiveTerms('Who owns ZX-4471?') },
    );
    expect(m.relevant.map((h) => h.chunk.id)).toEqual(['a', 'code']);
    expect(m.keptBy.get('code')).toBe('keyword');
    expect(m.keptBy.has('far')).toBe(false); // ranked too low
  });

  it('does not keep a top full-text match that shares only ordinary words', () => {
    // The OR'd keyword query ranks any chunk saying "water" or "sea" first.
    const question =
      'What is the boiling point of water at sea level in Celsius?';
    const m = selectRelevant(
      [hit('boat', 0.38, 1, 'Two women on a boat at sea, water all around.')],
      [],
      { ...opts, keywordTerms: distinctiveTerms(question) },
    );
    expect(m.relevant).toEqual([]);
    expect(m.keptBy.size).toBe(0);
  });

  it('keeps nothing on full-text rank alone when the question has no distinctive term', () => {
    const m = selectRelevant([hit('x', 0.2, 1, 'anything')], [], opts);
    expect(m.relevant).toEqual([]);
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

  it('keeps a top keyword match holding a code of the question whatever its score, first', () => {
    const long =
      'Section 233b. The generator contract is GEN-50917. Routine items followed.';
    const rerank = new Map([
      ['code', 0.047],
      ['b', 0.9],
    ]);
    const m = selectRelevant([hit('b', 0.6), hit('code', 0.3, 1, long)], [], {
      ...opts,
      rerank,
      keywordTerms: ['GEN-50917'],
    });
    expect(m.relevant.map((h) => h.chunk.id)).toEqual(['code', 'b']);
    expect(m.keptBy.get('code')).toBe('keyword');
    expect(m.keptBy.get('b')).toBe('rerank');
  });

  it('keeps the code match even when the reranker fills every slot', () => {
    const rerank = new Map([
      ['r1', 0.9],
      ['r2', 0.8],
      ['code', 0.01],
    ]);
    const m = selectRelevant(
      [
        hit('r1', 0.6),
        hit('r2', 0.6),
        hit('code', 0.3, 2, 'ticket WO-83316 here'),
      ],
      [],
      { ...opts, rerank, topK: 2, keywordTerms: ['WO-83316'] },
    );
    expect(m.relevant.map((h) => h.chunk.id)).toEqual(['code', 'r1']);
  });

  it('does not keep names or acronyms on their keyword rank alone', () => {
    const rerank = new Map([['m', 0.01]]);
    const m = selectRelevant(
      [hit('m', 0.4, 1, 'launch moved to March, NASA said')],
      [],
      {
        ...opts,
        rerank,
        keywordTerms: ['March', 'NASA'],
      },
    );
    expect(m.relevant).toEqual([]);
  });

  it('needs a top full-text rank for the code rule too', () => {
    const rerank = new Map([['c', 0.01]]);
    const m = selectRelevant([hit('c', 0.4, 9, 'GEN-50917')], [], {
      ...opts,
      rerank,
      keywordTerms: ['GEN-50917'],
    });
    expect(m.relevant).toEqual([]);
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

describe('distinctiveTerms', () => {
  it('picks codes, numbers, acronyms and mid-sentence names', () => {
    expect(
      distinctiveTerms(
        'Who owns ZX-4471 at Kessrow Bay, and is HERON on for Q3? Door 7319.',
      ),
    ).toEqual(['ZX-4471', 'Kessrow', 'Bay', 'HERON', 'Q3', '7319']);
  });

  it('skips ordinary words and the capital that starts a sentence', () => {
    expect(
      distinctiveTerms(
        'What is the boiling point of water? Tell me, I wonder.',
      ),
    ).toEqual([]);
  });

  it('collects from several texts once each', () => {
    expect(
      distinctiveTerms('how many days do Zorblax staff get', 'Zorblax leave'),
    ).toEqual(['Zorblax']);
  });
});

describe('mentionedFiles', () => {
  // A score the reranker gave: above MENTION_MIN_RERANK unless a test says otherwise.
  const SCORE = 0.01;
  const handbook = {
    filename: 'uat-glimmerfax-handbook.md',
    content: 'The office cat is called Biscotti.',
    score: SCORE,
  };

  it('finds a term in the file name or the content, whole words, ignoring case', () => {
    expect(mentionedFiles(['Glimmerfax'], [handbook])).toEqual([
      { filename: 'uat-glimmerfax-handbook.md', terms: ['Glimmerfax'] },
    ]);
    expect(mentionedFiles(['BISCOTTI'], [handbook])).toEqual([
      { filename: 'uat-glimmerfax-handbook.md', terms: ['BISCOTTI'] },
    ]);
    // Part of a word is not a mention.
    expect(mentionedFiles(['Glimmer'], [handbook])).toEqual([]);
  });

  it('matches codes across punctuation, as the question wrote them', () => {
    expect(
      mentionedFiles(
        ['INV-55120'],
        [
          {
            filename: 'bill.pdf',
            content: 'Invoice INV 55120. Total due.',
            score: SCORE,
          },
        ],
      ),
    ).toEqual([{ filename: 'bill.pdf', terms: ['INV-55120'] }]);
  });

  it('lists each file once, with every term it holds, best candidate first', () => {
    expect(
      mentionedFiles(
        ['Glimmerfax', 'Biscotti', 'Varga'],
        [
          { filename: 'other.txt', content: 'Ottoline Varga', score: SCORE },
          handbook,
          { ...handbook, content: 'Glimmerfax security: Varga' },
          { filename: 'none.txt', content: 'nothing here', score: SCORE },
        ],
      ),
    ).toEqual([
      { filename: 'other.txt', terms: ['Varga'] },
      {
        filename: 'uat-glimmerfax-handbook.md',
        terms: ['Glimmerfax', 'Biscotti', 'Varga'],
      },
    ]);
  });

  it('stops at the cap, and returns nothing without terms', () => {
    const files = Array.from({ length: 5 }, (_, i) => ({
      filename: `f${i}.txt`,
      content: 'Kessrow',
      score: SCORE,
    }));
    expect(mentionedFiles(['Kessrow'], files)).toHaveLength(
      MAX_MENTIONED_FILES,
    );
    expect(mentionedFiles([], [handbook])).toEqual([]);
  });

  it('needs the reranker to find the chunk relevant: a name held in passing is no mention', () => {
    const statement = {
      filename: 'Velora Oct SOA.pdf',
      content:
        'BLOCK 4 LOT 9 RIVERSIDE HEIGHTS MUNTINLUPA CITY METRO MANILA PHILIPPINES',
    };
    // The cheese question scored the statement 0.000028.
    expect(
      mentionedFiles(['Philippines'], [{ ...statement, score: 0.000028 }]),
    ).toEqual([]);
    expect(
      mentionedFiles(
        ['Philippines'],
        [{ ...statement, score: MENTION_MIN_RERANK - 1e-9 }],
      ),
    ).toEqual([]);
    expect(
      mentionedFiles(
        ['Philippines'],
        [{ ...statement, score: MENTION_MIN_RERANK }],
      ),
    ).toEqual([{ filename: 'Velora Oct SOA.pdf', terms: ['Philippines'] }]);
  });

  it('counts nothing without a score (reranker off or down), even a name in the file name', () => {
    expect(
      mentionedFiles(['Glimmerfax'], [{ ...handbook, score: null }]),
    ).toEqual([]);
  });

  it('keeps a file whose other chunk has the evidence', () => {
    expect(
      mentionedFiles(
        ['Glimmerfax'],
        [
          { ...handbook, score: 0.00001 },
          { ...handbook, content: 'Glimmerfax dental cover', score: 0.0078 },
        ],
      ),
    ).toEqual([
      { filename: 'uat-glimmerfax-handbook.md', terms: ['Glimmerfax'] },
    ]);
  });
});

describe('answerSupports', () => {
  it('matches a number, a code or a name the answer repeats', () => {
    expect(
      answerSupports(
        'The total is $23.75.',
        'MARIGOLD CAFE Table 9 TOTAL 23.75 USD',
      ),
    ).toBe(true);
    expect(
      answerSupports('Your flight is ZX482.', 'FLIGHT ZX482 to REYKJAVIK'),
    ).toBe(true);
    expect(
      answerSupports(
        'The tenant is Augustin Pell.',
        'Lease Agreement Tenant: Augustin Pell Unit: 12C',
      ),
    ).toBe(true);
    expect(
      answerSupports('Rent is 1985 dollars', 'Monthly rent: 1,985 dollars'),
    ).toBe(true);
  });

  it('does not match on ordinary words, single digits or chunk labels', () => {
    expect(
      answerSupports('The bakery opens early.', 'the bakery opens at dawn'),
    ).toBe(false);
    expect(answerSupports('It serves 6 people.', 'Serves 6. Total time')).toBe(
      false,
    );
    expect(
      answerSupports(
        'The tone is calm and the speech is short.',
        'Speech: hello there Tone: calm',
      ),
    ).toBe(false);
  });

  it('does not match a term the answer does not contain', () => {
    expect(
      answerSupports(
        'The capital of Canada is Ottawa.',
        'CINNABON ALABANG TOWN CENTER 215.00 LAZADA PHILS',
      ),
    ).toBe(false);
  });
});
