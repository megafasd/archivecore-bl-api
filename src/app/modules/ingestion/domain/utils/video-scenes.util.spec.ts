import {
  parseSceneScores,
  pickCuts,
  planScenes,
  segmentsByScene,
} from './video-scenes.util';

const opts = { maxSceneMs: 30_000, minSceneMs: 2_000, maxScenes: 40 };

describe('planScenes', () => {
  it('starts at zero and ends at the duration', () => {
    const scenes = planScenes([10_000, 20_000], 25_000, opts);
    expect(scenes.map((s) => [s.startMs, s.endMs])).toEqual([
      [0, 10_000],
      [10_000, 20_000],
      [20_000, 25_000],
    ]);
  });

  it('drops cuts that come too soon after the previous one', () => {
    const scenes = planScenes([5_000, 5_500, 6_000, 12_000], 20_000, opts);
    expect(scenes.map((s) => s.startMs)).toEqual([0, 5_000, 12_000]);
  });

  it('adds keyframes so no scene runs longer than maxSceneMs', () => {
    const scenes = planScenes([], 95_000, opts);
    expect(scenes).toHaveLength(4);
    for (const s of scenes)
      expect(s.endMs - s.startMs).toBeLessThanOrEqual(30_000);
    expect(scenes.at(-1)!.endMs).toBe(95_000);
  });

  it('caps the number of scenes and keeps the first', () => {
    const cuts = Array.from({ length: 200 }, (_, i) => (i + 1) * 3_000);
    const scenes = planScenes(cuts, 700_000, { ...opts, maxScenes: 10 });
    expect(scenes).toHaveLength(10);
    expect(scenes[0].startMs).toBe(0);
    expect(scenes.at(-1)!.endMs).toBe(700_000);
  });

  it('places the keyframe inside its scene', () => {
    for (const s of planScenes([10_000, 10_900 + 2_000], 40_000, opts)) {
      expect(s.frameAtMs).toBeGreaterThanOrEqual(s.startMs);
      expect(s.frameAtMs).toBeLessThan(s.endMs);
    }
  });

  it('returns nothing for an empty video', () => {
    expect(planScenes([1_000], 0, opts)).toEqual([]);
  });
});

describe('segmentsByScene', () => {
  it('assigns each segment by its midpoint', () => {
    const scenes = planScenes([10_000], 20_000, opts);
    const groups = segmentsByScene(scenes, [
      { text: 'a', startMs: 0, endMs: 4_000 },
      { text: 'b', startMs: 8_000, endMs: 14_000 }, // midpoint 11 s
      { text: 'c', startMs: 18_000, endMs: 21_000 }, // past the end
    ]);
    expect(groups.map((g) => g.map((s) => s.text))).toEqual([
      ['a'],
      ['b', 'c'],
    ]);
  });
});

describe('parseSceneScores', () => {
  it('pairs each pts_time with the following scene score', () => {
    const log = [
      '[Parsed_metadata_2 @ 0x1] frame:0    pts:0       pts_time:0',
      '[Parsed_metadata_2 @ 0x1] lavfi.scene_score=0.000800',
      '[Parsed_metadata_2 @ 0x1] frame:1    pts:2       pts_time:0.2',
      '[Parsed_metadata_2 @ 0x1] lavfi.scene_score=0.074486',
    ].join('\n');
    expect(parseSceneScores(log)).toEqual([
      { ms: 0, score: 0.0008 },
      { ms: 200, score: 0.074486 },
    ]);
  });
});

describe('pickCuts', () => {
  const frames = (scores: number[]) =>
    scores.map((score, i) => ({ ms: i * 200, score }));

  it('finds slide changes far below the film threshold', () => {
    // Static slides (~0.0008) with two text-only changes (~0.07).
    const s = frames([0.0008, 0.0007, 0.0745, 0.0009, 0.0008, 0.066, 0.0008]);
    expect(pickCuts(s, 0.3)).toEqual([400, 1000]);
  });

  it('ignores ordinary motion in busy footage', () => {
    const s = frames([0.03, 0.04, 0.035, 0.05, 0.45, 0.04, 0.03]);
    expect(pickCuts(s, 0.3)).toEqual([800]);
  });

  it('never cuts on noise below the floor', () => {
    expect(pickCuts(frames([0, 0, 0.001, 0, 0.015, 0]), 0.3)).toEqual([]);
  });

  it('handles no frames', () => {
    expect(pickCuts([], 0.3)).toEqual([]);
  });
});
