/**
 * How something was said: speaking rate, pauses and loudness, described in
 * plain words for one chunk of a recording.
 *
 * Everything is relative to the recording's own baseline (a naturally fast
 * speaker is not "fast"), and the wording only describes what was measured.
 * It never guesses at emotions such as "nervous". When nothing stands out,
 * the result is empty, so ordinary chunks get no extra line.
 */

/** One transcribed word with its position on the timeline. */
export interface TimedWord {
  text: string;
  startMs: number;
  endMs: number;
}

/** RMS loudness of one second of audio, in dBFS. */
export interface LoudnessSample {
  ms: number;
  db: number;
}

export interface DeliveryBaseline {
  /** Median words per second of speech time; 0 when unknown. */
  rate: number;
  /** Median loudness of the speech, in dBFS; null when unknown. */
  loudnessDb: number | null;
}

/** A chunk needs at least this many words before its rate means anything. */
export const MIN_WORDS = 8;
/** Rate relative to the baseline at or above which speech counts as fast. */
export const FAST_RATIO = 1.25;
/** Rate relative to the baseline at or below which speech counts as slow. */
export const SLOW_RATIO = 0.75;
/** A gap between words at least this long is reported on its own. */
export const LONG_PAUSE_MS = 2000;
/** Gaps at least this long count towards "frequent pauses". */
export const PAUSE_MS = 1000;
/** This many such gaps in one chunk make its pauses "frequent". */
export const FREQUENT_PAUSES = 3;
/** Difference from the baseline loudness that counts as louder or quieter. */
export const LOUDNESS_DELTA_DB = 4;
/** Seconds quieter than this are silence and do not count towards loudness. */
export const SILENCE_DB = -50;
/** Words per group when measuring the recording's typical rate. */
const RATE_GROUP = 10;

// Guards for generic files (music, B-roll, edited video, demo silences).

/**
 * Share of a chunk's audible time that is talk below which it gets no Delivery
 * line: the sound is mostly music, noise or B-roll, so loudness and gaps would
 * describe the soundtrack, not a speaker. Silence does not count against a
 * chunk (it distorts neither loudness nor rate). Sung lyrics still count as words.
 */
export const MIN_SPEECH_COVERAGE = 0.5;
/**
 * Gaps between words shorter than this count as talk (a speaker pausing);
 * longer ones count as non-speech (music bed, B-roll, a silent demo).
 */
export const SPEECH_GAP_MS = 5000;
/** Files with fewer spoken words per minute than this get no Delivery lines at all. */
export const MIN_WORDS_PER_MINUTE = 60;
/** A gap between words within this distance of a video cut is an edit, not a pause. */
export const CUT_TOLERANCE_MS = 500;

export interface DeliveryOptions {
  /** Video scene cuts; gaps that span one are not reported as pauses. */
  cutsMs?: number[];
}

/**
 * Whether delivery notes make sense for this file at all: false when it holds
 * too little speech (e.g. a screen recording with a few remarks, or music).
 */
export function deliveryApplies(
  words: TimedWord[],
  durationMs: number,
): boolean {
  if (durationMs <= 0) return false;
  return words.length / (durationMs / 60_000) >= MIN_WORDS_PER_MINUTE;
}

/**
 * Share of the audible part of [startMs, endMs) that is talk, 0..1.
 *
 * Talk is time inside words plus gaps between consecutive words shorter than
 * SPEECH_GAP_MS. Audible time is the seconds whose loudness is above
 * SILENCE_DB; without loudness measurements the whole window counts.
 */
export function speechCoverage(
  words: TimedWord[],
  startMs: number,
  endMs: number,
  loudness: LoudnessSample[] = [],
): number {
  if (endMs <= startMs) return 0;
  const clip = (a: number, b: number) =>
    Math.max(0, Math.min(b, endMs) - Math.max(a, startMs));
  const inWindow = words.filter((w) => w.endMs > startMs && w.startMs < endMs);
  let talk = 0;
  inWindow.forEach((w, i) => {
    talk += clip(w.startMs, w.endMs);
    const next = inWindow[i + 1];
    if (next && next.startMs - w.endMs < SPEECH_GAP_MS)
      talk += clip(w.endMs, next.startMs);
  });
  const audibleMs =
    loudness.length === 0
      ? endMs - startMs
      : 1000 *
        loudness.filter(
          (s) => s.ms >= startMs && s.ms < endMs && s.db > SILENCE_DB,
        ).length;
  // Quiet speech can fall under the silence floor, so talk may exceed "audible".
  const denominator = Math.max(audibleMs, talk);
  return denominator > 0 ? Math.min(1, talk / denominator) : 0;
}

/**
 * Parses ffmpeg `ametadata=print` output, where each measurement logs a
 * `pts_time:` line followed by its `lavfi.astats.Overall.RMS_level=` line.
 * Digital silence is reported as `-inf` and skipped.
 */
export function parseLoudness(stderr: string): LoudnessSample[] {
  const out: LoudnessSample[] = [];
  let ms: number | null = null;
  for (const line of stderr.split('\n')) {
    const t = /pts_time:\s*([\d.]+)/.exec(line);
    if (t) ms = Math.round(Number(t[1]) * 1000);
    const l = /lavfi\.astats\.Overall\.RMS_level=(\S+)/.exec(line);
    if (l && ms !== null) {
      const db = Number(l[1]);
      if (Number.isFinite(db)) out.push({ ms, db });
      ms = null;
    }
  }
  return out;
}

/** The recording's typical rate and loudness, the yardstick for every chunk. */
export function deliveryBaseline(
  words: TimedWord[],
  loudness: LoudnessSample[],
): DeliveryBaseline {
  const rates: number[] = [];
  for (let i = 0; i + RATE_GROUP <= words.length; i += RATE_GROUP) {
    const rate = speakingRate(words.slice(i, i + RATE_GROUP));
    if (rate > 0) rates.push(rate);
  }
  const voiced = loudness.filter((s) => s.db > SILENCE_DB).map((s) => s.db);
  return {
    rate: median(rates) ?? 0,
    loudnessDb: median(voiced),
  };
}

/**
 * The "Delivery:" line for the stretch [startMs, endMs), or '' when nothing
 * about it stands out against the baseline.
 */
export function describeDelivery(
  startMs: number,
  endMs: number,
  words: TimedWord[],
  loudness: LoudnessSample[],
  baseline: DeliveryBaseline,
  options: DeliveryOptions = {},
): string {
  // Guard: a chunk that is mostly not speech says nothing about a speaker.
  if (speechCoverage(words, startMs, endMs, loudness) < MIN_SPEECH_COVERAGE)
    return '';

  const inside = words.filter((w) => w.startMs >= startMs && w.startMs < endMs);
  const cuts = options.cutsMs ?? [];
  const notes: string[] = [];

  // Rate
  if (inside.length >= MIN_WORDS && baseline.rate > 0) {
    const ratio = speakingRate(inside) / baseline.rate;
    if (ratio >= FAST_RATIO) notes.push('speaking fast');
    else if (ratio <= SLOW_RATIO) notes.push('speaking slowly');
  }

  // Loudness
  const voiced = loudness
    .filter((s) => s.ms >= startMs && s.ms < endMs && s.db > SILENCE_DB)
    .map((s) => s.db);
  if (voiced.length > 0 && baseline.loudnessDb !== null) {
    const delta = mean(voiced) - baseline.loudnessDb;
    if (delta >= LOUDNESS_DELTA_DB) notes.push('louder than usual');
    else if (delta <= -LOUDNESS_DELTA_DB) notes.push('quieter than usual');
  }

  // Pauses between words. Guard: a gap spanning a video cut is an edit, not a pause.
  const gaps = inside
    .slice(1)
    .map((w, i) => ({
      ms: w.startMs - inside[i].endMs,
      at: inside[i].endMs,
      until: w.startMs,
    }))
    .filter(
      (g) =>
        !cuts.some(
          (c) =>
            c >= g.at - CUT_TOLERANCE_MS && c <= g.until + CUT_TOLERANCE_MS,
        ),
    );
  const longest = gaps.reduce<{ ms: number; at: number } | null>(
    (best, g) =>
      g.ms >= LONG_PAUSE_MS && (!best || g.ms > best.ms) ? g : best,
    null,
  );
  if (longest) {
    notes.push(
      `long pause (${Math.round(longest.ms / 1000)} s) at ${clock(longest.at)}`,
    );
  }
  if (gaps.filter((g) => g.ms >= PAUSE_MS).length >= FREQUENT_PAUSES) {
    notes.push('frequent pauses');
  }

  return notes.length ? `Delivery: ${notes.join(', ')}` : '';
}

/** Words per second of speech time: the span of the words minus pauses of a second or more. */
function speakingRate(words: TimedWord[]): number {
  if (words.length < 2) return 0;
  let span = words[words.length - 1].endMs - words[0].startMs;
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].startMs - words[i - 1].endMs;
    if (gap >= PAUSE_MS) span -= gap;
  }
  return span > 0 ? (words.length * 1000) / span : 0;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
