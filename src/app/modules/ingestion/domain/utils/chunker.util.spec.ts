import { countTokens } from 'src/app/common/utils/token-count.util';
import { chunkText } from './chunker.util';

const sentence = (i: number) =>
  `Sentence number ${i} talks about topic ${i % 7} in some detail.`;

const paragraphs = (n: number, perParagraph = 5) =>
  Array.from({ length: n }, (_, p) =>
    Array.from({ length: perParagraph }, (_, s) =>
      sentence(p * perParagraph + s),
    ).join(' '),
  ).join('\n\n');

describe('chunkText', () => {
  const opts = { maxTokens: 100, overlapTokens: 20 };

  it('returns nothing for empty or whitespace input', () => {
    expect(chunkText('', opts)).toEqual([]);
    expect(chunkText('  \n\n \t', opts)).toEqual([]);
  });

  it('keeps short text as one chunk with an exact token count', () => {
    const [only, ...rest] = chunkText('Hello there. General Kenobi.', opts);
    expect(rest).toHaveLength(0);
    expect(only.content).toBe('Hello there. General Kenobi.');
    expect(only.tokenCount).toBe(countTokens(only.content));
  });

  it('never exceeds maxTokens', () => {
    const chunks = chunkText(paragraphs(30), opts);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.tokenCount).toBeLessThanOrEqual(opts.maxTokens);
      expect(c.tokenCount).toBe(countTokens(c.content));
    }
  });

  it('overlaps consecutive chunks by up to overlapTokens', () => {
    const chunks = chunkText(paragraphs(30), opts);
    for (let i = 1; i < chunks.length; i++) {
      const firstSentence = chunks[i].content.split(/(?<=\.)\s/)[0];
      // The next chunk starts with text that ended the previous chunk.
      expect(chunks[i - 1].content).toContain(firstSentence);
      expect(countTokens(firstSentence)).toBeLessThanOrEqual(
        opts.overlapTokens,
      );
    }
  });

  it('loses no content', () => {
    const text = paragraphs(20);
    const joined = chunkText(text, opts)
      .map((c) => c.content)
      .join(' ');
    for (let i = 0; i < 100; i++) expect(joined).toContain(sentence(i));
  });

  it('prefers paragraph boundaries when a paragraph fits', () => {
    const text = paragraphs(6, 3); // each paragraph ~45 tokens: two fit per chunk
    const chunks = chunkText(text, { maxTokens: 100, overlapTokens: 0 });
    for (const c of chunks) expect(c.content.endsWith('detail.')).toBe(true);
  });

  it('hard-splits a run with no separators', () => {
    const blob = 'x'.repeat(5000);
    const chunks = chunkText(blob, opts);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks)
      expect(c.tokenCount).toBeLessThanOrEqual(opts.maxTokens);
    expect(chunks.map((c) => c.content).join('')).toContain('x'.repeat(100));
  });

  it('rejects an overlap that is not smaller than the chunk size', () => {
    expect(() =>
      chunkText('abc', { maxTokens: 10, overlapTokens: 10 }),
    ).toThrow();
  });
});
