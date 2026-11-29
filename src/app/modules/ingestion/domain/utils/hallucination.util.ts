import { deflateSync } from 'node:zlib';
import type { TimedWord } from './delivery.util';
import type { TimedSegment } from './segment-chunker.util';

/**
 * Whisper sometimes invents text over long stretches of noise or music:
 * a phrase looped inside one segment, the last real sentence repeated as
 * segment after segment, or segments timed after the audio has ended. That
 * text would be embedded and searched like real speech, so it is removed
 * before chunking.
 *
 * The rules are deliberately narrow, one per pattern observed. The server's
 * own scores are not used: no_speech_prob was 0 even on pure noise, and its
 * compression_ratio covers a whole 30 s decoding window, so trusting it would
 * also discard real speech that shares a window with a loop.
 */

/** Text compresses this much better than ordinary speech only when it loops (Whisper's own threshold). */
export const MAX_COMPRESSION_RATIO = 2.4;
/** A back-to-back repeat must have at least this many words to be dropped ("No. No." stays). */
export const MIN_REPEAT_WORDS = 3;

export type DropReason = 'repetitive-text' | 'repeated-segment' | 'after-end';

export interface DroppedSegment {
  segment: TimedSegment;
  reason: DropReason;
}

/** Bytes of text divided by bytes after zlib compression, as Whisper measures it. */
export function compressionRatio(text: string): number {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length === 0) return 0;
  return bytes.length / deflateSync(bytes).length;
}

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Splits segments into those kept and those dropped as hallucinations.
 * `durationMs` is the audio's real length; 0 disables the after-end rule.
 */
export function filterHallucinations(
  segments: TimedSegment[],
  durationMs: number,
): { kept: TimedSegment[]; dropped: DroppedSegment[] } {
  const kept: TimedSegment[] = [];
  const dropped: DroppedSegment[] = [];
  let previous = '';

  for (const segment of segments) {
    const text = normalize(segment.text);
    let reason: DropReason | null = null;
    if (durationMs > 0 && segment.startMs >= durationMs) reason = 'after-end';
    else if (compressionRatio(segment.text.trim()) > MAX_COMPRESSION_RATIO)
      reason = 'repetitive-text';
    else if (
      text !== '' &&
      text === previous &&
      text.split(' ').length >= MIN_REPEAT_WORDS
    )
      reason = 'repeated-segment';

    if (reason) dropped.push({ segment, reason });
    else kept.push(segment);
    // Compare with the previous segment even if it was dropped, so a whole run goes.
    previous = text;
  }
  return { kept, dropped };
}

/** Removes words that start inside a dropped segment, so no measurement uses invented words. */
export function dropWordsIn(
  words: TimedWord[],
  dropped: DroppedSegment[],
): TimedWord[] {
  if (dropped.length === 0) return words;
  return words.filter(
    (w) =>
      !dropped.some(
        (d) => w.startMs >= d.segment.startMs && w.startMs < d.segment.endMs,
      ),
  );
}
