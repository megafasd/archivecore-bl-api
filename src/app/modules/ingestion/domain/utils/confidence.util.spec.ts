import {
  chunkConfidence,
  confidenceFromLogprob,
  describeConfidence,
  LOW_CONFIDENCE_LINE,
} from './confidence.util';
import type { TimedSegment } from './segment-chunker.util';

const seg = (
  startS: number,
  endS: number,
  confidence?: number,
): TimedSegment => ({
  text: 'words',
  startMs: startS * 1000,
  endMs: endS * 1000,
  confidence,
});

describe('confidenceFromLogprob', () => {
  it('turns avg_logprob into a probability', () => {
    expect(confidenceFromLogprob(0)).toBe(1);
    expect(confidenceFromLogprob(Math.log(0.43))).toBeCloseTo(0.43, 5);
  });

  it('is undefined when Whisper gave none', () => {
    expect(confidenceFromLogprob(undefined)).toBeUndefined();
    expect(confidenceFromLogprob(Number.NaN)).toBeUndefined();
  });
});

describe('chunkConfidence', () => {
  // Values measured on the song: 0.85 for 0–30 s, 0.43 for 120–150 s.
  const song = [
    seg(0, 10, 0.85),
    seg(10, 30, 0.85),
    seg(120, 135, 0.43),
    seg(135, 150, 0.43),
  ];

  it('averages the segments inside the chunk', () => {
    expect(chunkConfidence(song, 0, 30_000)).toBeCloseTo(0.85, 5);
    expect(chunkConfidence(song, 120_000, 150_000)).toBeCloseTo(0.43, 5);
  });

  it('weights by duration across windows', () => {
    // 20 s at 0.9 and 10 s at 0.3 -> 0.7
    expect(
      chunkConfidence([seg(0, 20, 0.9), seg(20, 30, 0.3)], 0, 30_000),
    ).toBeCloseTo(0.7, 5);
  });

  it('assigns a segment by its midpoint', () => {
    // 25–35 s has its midpoint at 30 s, so it belongs to the next chunk.
    expect(chunkConfidence([seg(25, 35, 0.2)], 0, 30_000)).toBeNull();
    expect(chunkConfidence([seg(25, 35, 0.2)], 30_000, 60_000)).toBeCloseTo(
      0.2,
      5,
    );
  });

  it('is null when nothing in range has a confidence', () => {
    expect(chunkConfidence([seg(0, 10)], 0, 10_000)).toBeNull();
    expect(chunkConfidence([], 0, 10_000)).toBeNull();
  });
});

describe('describeConfidence', () => {
  it('flags only low confidence', () => {
    expect(describeConfidence(0.43, 0.6)).toBe(LOW_CONFIDENCE_LINE);
    expect(describeConfidence(0.85, 0.6)).toBe('');
    expect(describeConfidence(0.6, 0.6)).toBe('');
  });

  it('says nothing when unknown or switched off', () => {
    expect(describeConfidence(null, 0.6)).toBe('');
    expect(describeConfidence(0.1, 0)).toBe('');
  });
});
