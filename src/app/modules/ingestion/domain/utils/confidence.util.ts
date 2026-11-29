import type { TimedSegment } from './segment-chunker.util';

/**
 * How sure Whisper was about a stretch of transcript, as a hint for the chat
 * model to hedge. Confidence is exp(avg_logprob): the average probability
 * Whisper gave the tokens it chose, 0..1.
 *
 * It is a weak signal. This server reports one value per 30 s decoding
 * window, not per segment, and Whisper can be confidently wrong: in the song
 * that motivated this, the misheard line sat in a window scoring 0.85, as
 * high as clean speech. User corrections are the real fix.
 */

export const LOW_CONFIDENCE_LINE =
  'Transcript: low confidence, may contain mishearings';

/** Converts Whisper's avg_logprob into a 0..1 confidence. */
export function confidenceFromLogprob(
  avgLogprob: number | undefined,
): number | undefined {
  return avgLogprob === undefined || !Number.isFinite(avgLogprob)
    ? undefined
    : Math.exp(avgLogprob);
}

/**
 * Mean confidence of the segments whose midpoint falls in [startMs, endMs),
 * weighted by duration, or null when none of them carries a confidence.
 */
export function chunkConfidence(
  segments: TimedSegment[],
  startMs: number,
  endMs: number,
): number | null {
  let weighted = 0;
  let total = 0;
  for (const s of segments) {
    if (s.confidence === undefined) continue;
    const mid = (s.startMs + s.endMs) / 2;
    if (mid < startMs || mid >= endMs) continue;
    const length = Math.max(1, s.endMs - s.startMs);
    weighted += s.confidence * length;
    total += length;
  }
  return total > 0 ? weighted / total : null;
}

/** The "Transcript:" line, or '' when confidence is unknown, the check is off (threshold 0) or fine. */
export function describeConfidence(
  confidence: number | null,
  threshold: number,
): string {
  if (confidence === null || threshold <= 0) return '';
  return confidence < threshold ? LOW_CONFIDENCE_LINE : '';
}
