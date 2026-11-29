import {
  deliveryApplies,
  deliveryBaseline,
  describeDelivery,
  LoudnessSample,
  MIN_SPEECH_COVERAGE,
  parseLoudness,
  speechCoverage,
  TimedWord,
} from './delivery.util';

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

/** Ordinary speech filling 0–10 s, so the coverage guard does not apply. */
const talk10s = words(25, 0);

/** A halting speaker: a 1.2 s pause after every third word; ends at 8 s. */
function halting(): TimedWord[] {
  const w: TimedWord[] = [];
  let t = 0;
  for (let i = 0; i < 12; i++) {
    w.push({ text: `w${i}`, startMs: t, endMs: t + 300 });
    t += 300 + (i % 3 === 2 ? 1200 : 100);
  }
  return w;
}

describe('describeDelivery', () => {
  it('says nothing about an ordinary stretch', () => {
    expect(
      describeDelivery(0, 20_000, steadyWords, steadyLoudness, baseline),
    ).toBe('');
  });

  it('notices fast and slow speech', () => {
    const fast = words(30, 0, 150, 50); // 5 words/s, ends at 5.95 s
    expect(describeDelivery(0, 6000, fast, [], baseline)).toBe(
      'Delivery: speaking fast',
    );
    const slow = words(10, 0, 600, 200); // 1.25 words/s, ends at 7.8 s
    expect(describeDelivery(0, 8000, slow, [], baseline)).toBe(
      'Delivery: speaking slowly',
    );
  });

  it('needs enough words to judge the rate', () => {
    const fewFast = words(5, 0, 150, 50);
    expect(describeDelivery(0, 1000, fewFast, [], baseline)).toBe('');
  });

  it('notices louder and quieter stretches, skipping silence', () => {
    expect(
      describeDelivery(0, 10_000, talk10s, loud(0, 10_000, -14), baseline),
    ).toBe('Delivery: louder than usual');
    expect(
      describeDelivery(0, 10_000, talk10s, loud(0, 10_000, -26), baseline),
    ).toBe('Delivery: quieter than usual');
    const withSilence = [...loud(0, 5000, -21), ...loud(5000, 10_000, -80)];
    expect(describeDelivery(0, 10_000, talk10s, withSilence, baseline)).toBe(
      '',
    );
  });

  it('reports the longest pause with its time', () => {
    const w = [...words(10, 0), ...words(10, 7000)]; // 3.1 s gap after 3.9 s
    expect(describeDelivery(0, 11_000, w, [], baseline)).toContain(
      'long pause (3 s) at 0:03',
    );
  });

  it('reports frequent shorter pauses', () => {
    const out = describeDelivery(0, 8000, halting(), [], baseline);
    expect(out).toContain('frequent pauses');
    expect(out).not.toContain('long pause');
  });

  it('only looks at words inside the stretch', () => {
    const w = [...words(10, 0), ...words(10, 60_000)];
    expect(describeDelivery(0, 5000, w, [], baseline)).not.toContain('pause');
  });

  it('combines notes in one line', () => {
    const fast = words(30, 0, 150, 50);
    expect(describeDelivery(0, 6000, fast, loud(0, 6000, -12), baseline)).toBe(
      'Delivery: speaking fast, louder than usual',
    );
  });
});

describe('guard: chunks that are mostly not speech', () => {
  it('ignores a short remark followed by loud music', () => {
    const remark = words(10, 0); // 3.9 s of talk in a 30 s chunk
    expect(
      describeDelivery(0, 30_000, remark, loud(0, 30_000, -8), baseline),
    ).toBe('');
  });

  it('ignores a demo with a remark every 10 s', () => {
    const remarks = [0, 10_000, 20_000].flatMap((t) => words(5, t));
    expect(speechCoverage(remarks, 0, 30_000)).toBeLessThan(
      MIN_SPEECH_COVERAGE,
    );
    expect(
      describeDelivery(0, 30_000, remarks, loud(0, 30_000, -10), baseline),
    ).toBe('');
  });

  it('does not hold silence against a chunk', () => {
    // 13 s of slow, quiet speech, then 14 s of silence (e.g. a silent outro).
    const slow = words(16, 0, 600, 200); // 1.25 words/s, ends at 12.6 s
    const audio = [...loud(0, 13_000, -26), ...loud(13_000, 27_000, -90)];
    expect(speechCoverage(slow, 0, 27_000, audio)).toBeGreaterThan(0.9);
    expect(describeDelivery(0, 27_000, slow, audio, baseline)).toBe(
      'Delivery: speaking slowly, quieter than usual',
    );
  });

  it('still holds audible non-speech against a chunk', () => {
    const slow = words(16, 0, 600, 200);
    const audio = [...loud(0, 13_000, -26), ...loud(13_000, 27_000, -15)];
    expect(speechCoverage(slow, 0, 27_000, audio)).toBeLessThan(
      MIN_SPEECH_COVERAGE,
    );
    expect(describeDelivery(0, 27_000, slow, audio, baseline)).toBe('');
  });

  it('counts ordinary pauses as talk, so a halting speaker is still described', () => {
    expect(speechCoverage(halting(), 0, 8000)).toBe(1);
  });

  it('measures coverage only inside the window', () => {
    expect(speechCoverage(words(25, 0), 0, 10_000)).toBeCloseTo(0.99, 2);
    expect(speechCoverage(words(25, 0), 20_000, 30_000)).toBe(0);
    expect(speechCoverage([], 0, 0)).toBe(0);
  });
});

describe('guard: pauses at video cuts', () => {
  const twoTakes = [...words(10, 0), ...words(10, 7000)]; // gap 3.9 s – 7 s

  it('does not report a gap that spans a cut', () => {
    expect(
      describeDelivery(0, 11_000, twoTakes, [], baseline, { cutsMs: [5000] }),
    ).not.toContain('pause');
  });

  it('allows for cut timing slightly outside the gap', () => {
    expect(
      describeDelivery(0, 11_000, twoTakes, [], baseline, { cutsMs: [3500] }),
    ).not.toContain('pause');
  });

  it('still reports the pause when the cut is elsewhere', () => {
    expect(
      describeDelivery(0, 11_000, twoTakes, [], baseline, { cutsMs: [20_000] }),
    ).toContain('long pause (3 s) at 0:03');
  });

  it('does not count cut gaps towards frequent pauses', () => {
    const cuts = [1500, 3800, 6100]; // inside each 1.2 s gap of the halting speaker
    expect(
      describeDelivery(0, 8000, halting(), [], baseline, { cutsMs: cuts }),
    ).not.toContain('frequent pauses');
  });
});

describe('guard: files with little speech', () => {
  it('applies to ordinary speech', () => {
    expect(deliveryApplies(steadyWords, 60_000)).toBe(true); // 150 words/min
  });

  it('skips files under the words-per-minute floor', () => {
    expect(deliveryApplies(words(20, 0), 60_000)).toBe(false); // 20 words/min
    expect(deliveryApplies(words(59, 0), 60_000)).toBe(false);
    expect(deliveryApplies(words(60, 0), 60_000)).toBe(true);
  });

  it('skips empty or unknown durations', () => {
    expect(deliveryApplies([], 60_000)).toBe(false);
    expect(deliveryApplies(steadyWords, 0)).toBe(false);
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
