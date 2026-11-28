import {
  deliveryBaseline,
  describeDelivery,
  LoudnessSample,
  parseLoudness,
  TimedWord,
} from './delivery';

/** `count` evenly spaced words: each lasts `wordMs`, followed by `gapMs` of silence. */
function words(
  count: number,
  startMs: number,
  wordMs = 300,
  gapMs = 100,
): TimedWord[] {
  return Array.from({ length: count }, (_, i) => {
    const s = startMs + i * (wordMs + gapMs);
    return { text: `w${i}`, startMs: s, endMs: s + wordMs };
  });
}

/** One loudness sample per second over [fromMs, toMs). */
function loud(fromMs: number, toMs: number, db: number): LoudnessSample[] {
  const out: LoudnessSample[] = [];
  for (let ms = fromMs; ms < toMs; ms += 1000) out.push({ ms, db });
  return out;
}

// A 60-second recording at 2.5 words/s and -20 dBFS.
const steadyWords = words(150, 0);
const steadyLoudness = loud(0, 60_000, -20);
const baseline = deliveryBaseline(steadyWords, steadyLoudness);

describe('deliveryBaseline', () => {
  it('measures the typical rate and loudness', () => {
    // 10 words from the first start to the last end: 9 × 400 ms + 300 ms = 3.9 s.
    expect(baseline.rate).toBeCloseTo(10 / 3.9, 5);
    expect(baseline.loudnessDb).toBe(-20);
  });

  it('ignores silence when measuring loudness', () => {
    const b = deliveryBaseline(steadyWords, [
      ...loud(0, 10_000, -20),
      ...loud(10_000, 40_000, -70),
    ]);
    expect(b.loudnessDb).toBe(-20);
  });

  it('is empty for no input', () => {
    expect(deliveryBaseline([], [])).toEqual({ rate: 0, loudnessDb: null });
  });
});

describe('describeDelivery', () => {
  it('says nothing about an ordinary stretch', () => {
    expect(
      describeDelivery(0, 20_000, steadyWords, steadyLoudness, baseline),
    ).toBe('');
  });

  it('notices fast and slow speech', () => {
    const fast = words(30, 0, 150, 50); // 5 words/s
    expect(describeDelivery(0, 10_000, fast, [], baseline)).toBe(
      'Delivery: speaking fast',
    );
    const slow = words(10, 0, 600, 200); // 1.25 words/s
    expect(describeDelivery(0, 10_000, slow, [], baseline)).toBe(
      'Delivery: speaking slowly',
    );
  });

  it('needs enough words to judge the rate', () => {
    const fewFast = words(5, 0, 150, 50);
    expect(describeDelivery(0, 10_000, fewFast, [], baseline)).toBe('');
  });

  it('notices louder and quieter stretches, skipping silence', () => {
    expect(
      describeDelivery(0, 10_000, [], loud(0, 10_000, -14), baseline),
    ).toBe('Delivery: louder than usual');
    expect(
      describeDelivery(0, 10_000, [], loud(0, 10_000, -26), baseline),
    ).toBe('Delivery: quieter than usual');
    const withSilence = [...loud(0, 5000, -21), ...loud(5000, 10_000, -80)];
    expect(describeDelivery(0, 10_000, [], withSilence, baseline)).toBe('');
  });

  it('reports the longest pause with its time', () => {
    const w = [...words(10, 0), ...words(10, 4000 + 3000)]; // 3 s gap after 3.9 s
    expect(describeDelivery(0, 20_000, w, [], baseline)).toContain(
      'long pause (3 s) at 0:03',
    );
  });

  it('reports frequent shorter pauses', () => {
    const w: TimedWord[] = [];
    let t = 0;
    for (let i = 0; i < 12; i++) {
      w.push({ text: `w${i}`, startMs: t, endMs: t + 300 });
      t += 300 + (i % 3 === 2 ? 1200 : 100); // a 1.2 s gap every third word
    }
    const out = describeDelivery(0, 30_000, w, [], baseline);
    expect(out).toContain('frequent pauses');
    expect(out).not.toContain('long pause');
  });

  it('only looks at words inside the stretch', () => {
    const w = [...words(10, 0), ...words(10, 60_000)];
    expect(describeDelivery(0, 5000, w, [], baseline)).not.toContain('pause');
  });

  it('combines notes in one line', () => {
    const fast = words(30, 0, 150, 50);
    expect(
      describeDelivery(0, 10_000, fast, loud(0, 10_000, -12), baseline),
    ).toBe('Delivery: speaking fast, louder than usual');
  });
});

describe('parseLoudness', () => {
  it('pairs each pts_time with the RMS level and skips -inf', () => {
    const log = [
      '[Parsed_ametadata_2 @ 0x1] frame:0    pts:0       pts_time:0',
      '[Parsed_ametadata_2 @ 0x1] lavfi.astats.Overall.RMS_level=-21.503',
      '[Parsed_ametadata_2 @ 0x1] frame:1    pts:16000   pts_time:1',
      '[Parsed_ametadata_2 @ 0x1] lavfi.astats.Overall.RMS_level=-inf',
      '[Parsed_ametadata_2 @ 0x1] frame:2    pts:32000   pts_time:2',
      '[Parsed_ametadata_2 @ 0x1] lavfi.astats.Overall.RMS_level=-18.25',
    ].join('\n');
    expect(parseLoudness(log)).toEqual([
      { ms: 0, db: -21.503 },
      { ms: 2000, db: -18.25 },
    ]);
  });
});
