import { countTokens } from 'src/app/common/utils/token-count.util';
import { chunkSegments, TimedSegment } from './segment-chunker.util';

/** 10-second segments of roughly 15 tokens each. */
const segments = (n: number): TimedSegment[] =>
  Array.from({ length: n }, (_, i) => ({
    text: `Segment ${i} says something about subject number ${i}.`,
    startMs: i * 10_000,
    endMs: (i + 1) * 10_000,
  }));

describe('chunkSegments', () => {
  const opts = { maxTokens: 60, overlapTokens: 15 };

  it('returns nothing for no or blank segments', () => {
    expect(chunkSegments([], opts)).toEqual([]);
    expect(
      chunkSegments([{ text: '  ', startMs: 0, endMs: 1000 }], opts),
    ).toEqual([]);
  });

  it('keeps each window within maxTokens', () => {
    const chunks = chunkSegments(segments(40), opts);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.tokenCount).toBeLessThanOrEqual(opts.maxTokens);
      expect(c.tokenCount).toBe(countTokens(c.content));
    }
  });

  it('takes timestamps from the first and last segment of each window', () => {
    const [first, second] = chunkSegments(segments(40), opts);
    expect(first.startMs).toBe(0);
    expect(first.endMs % 10_000).toBe(0);
    expect(first.content.startsWith('Segment 0 ')).toBe(true);
    // The overlap repeats the previous window's last segment, so the next one starts 10 s before it ended.
    expect(second.startMs).toBe(first.endMs - 10_000);
  });

  it('covers the whole timeline in order', () => {
    const chunks = chunkSegments(segments(40), opts);
    expect(chunks.at(-1)!.endMs).toBe(400_000);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].startMs).toBeGreaterThanOrEqual(chunks[i - 1].startMs);
      expect(chunks[i].startMs).toBeLessThan(chunks[i - 1].endMs + 1);
    }
  });

  it('caps window duration when maxDurationMs is set', () => {
    const chunks = chunkSegments(segments(40), {
      ...opts,
      maxDurationMs: 30_000,
    });
    for (const c of chunks)
      expect(c.endMs - c.startMs).toBeLessThanOrEqual(30_000);
  });

  it('keeps the duration cap when a short segment spans a long stretch', () => {
    // Whisper sometimes stretches a few words over music or noise: 2 tokens, 26 s.
    const stretched = { text: 'Welcome everyone.', startMs: 0, endMs: 26_000 };
    const rest = Array.from({ length: 6 }, (_, i) => ({
      text: `Sentence ${i} about the dashboard.`,
      startMs: 26_000 + i * 4000,
      endMs: 30_000 + i * 4000,
    }));
    const chunks = chunkSegments([stretched, ...rest], {
      maxTokens: 400,
      overlapTokens: 60,
      maxDurationMs: 30_000,
    });
    for (const c of chunks)
      expect(c.endMs - c.startMs).toBeLessThanOrEqual(30_000);
    // The stretched segment opens only the first window, not every one.
    expect(chunks.filter((c) => c.startMs === 0)).toHaveLength(1);
  });

  it('splits one over-long segment and shares its time range', () => {
    const long = {
      text: Array.from({ length: 200 }, (_, i) => `word${i}.`).join(' '),
      startMs: 5_000,
      endMs: 65_000,
    };
    const chunks = chunkSegments([long], { maxTokens: 60, overlapTokens: 0 });
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0].startMs).toBe(5_000);
    expect(chunks.at(-1)!.endMs).toBe(65_000);
    for (let i = 1; i < chunks.length; i++)
      expect(chunks[i].startMs).toBe(chunks[i - 1].endMs);
  });
});
