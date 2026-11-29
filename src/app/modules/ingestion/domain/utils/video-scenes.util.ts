import { TimedSegment } from './segment-chunker.util';

export interface Scene {
  index: number;
  startMs: number;
  endMs: number;
  /** Time of the keyframe that represents the scene. */
  frameAtMs: number;
}

export interface SceneOptions {
  /** Longest a scene may run without a keyframe (the fixed-rate floor). */
  maxSceneMs: number;
  /** Cuts closer than this to the previous one are ignored (flashes, fades). */
  minSceneMs: number;
  /** Upper bound on keyframes per video; extra cuts are dropped evenly. */
  maxScenes: number;
}

/**
 * Turns detected scene cuts into scenes: always starts at 0, drops cuts that
 * come too soon after the previous one, splits long static stretches so no
 * scene exceeds `maxSceneMs`, then thins evenly to `maxScenes`.
 *
 * Scene-change sampling beats a fixed frame rate: static slides yield one frame
 * instead of dozens of duplicates, and fast cuts are not skipped.
 */
export function planScenes(
  cutsMs: number[],
  durationMs: number,
  opts: SceneOptions,
): Scene[] {
  if (durationMs <= 0) return [];

  const starts: number[] = [0];
  for (const cut of [...cutsMs].sort((a, b) => a - b)) {
    if (cut <= 0 || cut >= durationMs) continue;
    if (cut - starts[starts.length - 1] >= opts.minSceneMs) starts.push(cut);
  }

  // Floor: no gap between keyframes longer than maxSceneMs.
  const filled: number[] = [];
  starts.forEach((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1] : durationMs;
    const parts = Math.max(1, Math.ceil((end - start) / opts.maxSceneMs));
    for (let p = 0; p < parts; p++)
      filled.push(Math.round(start + ((end - start) * p) / parts));
  });

  // Cap: keep an even spread, always including the first scene.
  let kept = filled;
  if (filled.length > opts.maxScenes) {
    const step = filled.length / opts.maxScenes;
    kept = Array.from(
      { length: opts.maxScenes },
      (_, i) => filled[Math.floor(i * step)],
    );
  }

  return kept.map((startMs, index) => {
    const endMs = index + 1 < kept.length ? kept[index + 1] : durationMs;
    // A frame slightly into the scene avoids transition blur at the cut itself.
    const frameAtMs = Math.min(
      startMs + Math.min(1000, (endMs - startMs) / 3),
      endMs - 1,
    );
    return {
      index,
      startMs,
      endMs,
      frameAtMs: Math.max(0, Math.round(frameAtMs)),
    };
  });
}

/** Assigns each transcript segment to the scene containing its midpoint. */
export function segmentsByScene(
  scenes: Scene[],
  segments: TimedSegment[],
): TimedSegment[][] {
  const out: TimedSegment[][] = scenes.map(() => []);
  for (const seg of segments) {
    const mid = (seg.startMs + seg.endMs) / 2;
    const i = scenes.findIndex((s) => mid >= s.startMs && mid < s.endMs);
    out[i === -1 ? scenes.length - 1 : i]?.push(seg);
  }
  return out;
}

export interface SceneScore {
  ms: number;
  /** ffmpeg's scene score: mean absolute difference from the previous frame, 0..1. */
  score: number;
}

/**
 * Parses ffmpeg `metadata=print` output, where each frame logs a
 * `pts_time:` line followed by its `lavfi.scene_score=` line.
 */
export function parseSceneScores(stderr: string): SceneScore[] {
  const out: SceneScore[] = [];
  let ms: number | null = null;
  for (const line of stderr.split('\n')) {
    const t = /pts_time:\s*([\d.]+)/.exec(line);
    if (t) ms = Math.round(Number(t[1]) * 1000);
    const s = /lavfi\.scene_score=([\d.]+)/.exec(line);
    if (s && ms !== null) {
      out.push({ ms, score: Number(s[1]) });
      ms = null;
    }
  }
  return out;
}

/**
 * Picks scene cuts adaptively. A frame is a cut when its score clears the
 * absolute `threshold` (hard cuts in film), or when it is `ratio` times the
 * video's median score and above `floor`. The second rule catches slide and
 * screen changes, where only text changes and scores stay small (~0.07), while
 * the median keeps ordinary motion from counting.
 */
export function pickCuts(
  scores: SceneScore[],
  threshold: number,
  ratio = 8,
  floor = 0.02,
): number[] {
  if (scores.length === 0) return [];
  const sorted = scores.map((s) => s.score).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const relative = Math.max(floor, median * ratio);
  return scores
    .filter((s) => s.score >= threshold || s.score >= relative)
    .map((s) => s.ms);
}
