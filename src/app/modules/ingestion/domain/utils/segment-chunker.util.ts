import { countTokens } from 'src/app/common/utils/token-count.util';
import { chunkText, ChunkOptions } from './chunker.util';

/** A stretch of transcript with its position on the timeline. */
export interface TimedSegment {
  text: string;
  startMs: number;
  endMs: number;
  /** Whisper's confidence in this text, 0..1 (exp of avg_logprob), when known. */
  confidence?: number;
}

export interface TimedChunk {
  content: string;
  tokenCount: number;
  startMs: number;
  endMs: number;
}

export interface SegmentChunkOptions extends ChunkOptions {
  /** Optional cap on a window's length, so citations point at a short span. */
  maxDurationMs?: number;
}

/**
 * Packs consecutive transcript segments into windows of at most `maxTokens`,
 * keeping the start of the first segment and the end of the last as the
 * window's timestamps. Trailing segments (up to `overlapTokens`) are repeated at
 * the start of the next window, like the text chunker's overlap.
 *
 * A single segment longer than `maxTokens` is split with the text chunker and
 * its time range shared out in proportion to the text length.
 */
export function chunkSegments(
  segments: TimedSegment[],
  opts: SegmentChunkOptions,
): TimedChunk[] {
  const pieces = segments
    .map((s) => ({ ...s, text: s.text.trim() }))
    .filter((s) => s.text.length > 0)
    .flatMap((s) => splitLongSegment(s, opts))
    .map((s) => ({ ...s, tokens: countTokens(s.text) }));

  const chunks: TimedChunk[] = [];
  const window: typeof pieces = [];
  let windowTokens = 0;

  const emit = () => {
    if (window.length === 0) return;
    const content = window.map((p) => p.text).join(' ');
    chunks.push({
      content,
      tokenCount: countTokens(content),
      startMs: window[0].startMs,
      endMs: window[window.length - 1].endMs,
    });
  };

  for (const piece of pieces) {
    const tooLong =
      opts.maxDurationMs !== undefined &&
      window.length > 0 &&
      piece.endMs - window[0].startMs > opts.maxDurationMs;
    if (
      window.length > 0 &&
      (windowTokens + piece.tokens > opts.maxTokens || tooLong)
    ) {
      emit();
      // Keep a tail as overlap, but only what still leaves room for this piece
      // in both tokens and time. Without the time check, a few words that
      // Whisper stretched over a long stretch of music stay at the front of
      // every following window, and the windows grow past the duration cap.
      while (
        window.length > 0 &&
        (windowTokens > opts.overlapTokens ||
          windowTokens + piece.tokens > opts.maxTokens ||
          (opts.maxDurationMs !== undefined &&
            piece.endMs - window[0].startMs > opts.maxDurationMs))
      ) {
        windowTokens -= window.shift()!.tokens;
      }
    }
    window.push(piece);
    windowTokens += piece.tokens;
  }
  emit();
  return chunks;
}

function splitLongSegment(s: TimedSegment, opts: ChunkOptions): TimedSegment[] {
  if (countTokens(s.text) <= opts.maxTokens) return [s];
  const parts = chunkText(s.text, {
    maxTokens: opts.maxTokens,
    overlapTokens: 0,
  });
  const total = parts.reduce((n, p) => n + p.content.length, 0);
  const span = s.endMs - s.startMs;
  let cursor = s.startMs;
  return parts.map((p, i) => {
    const end =
      i === parts.length - 1
        ? s.endMs
        : Math.round(cursor + (span * p.content.length) / total);
    const out = { text: p.content, startMs: cursor, endMs: end };
    cursor = end;
    return out;
  });
}
