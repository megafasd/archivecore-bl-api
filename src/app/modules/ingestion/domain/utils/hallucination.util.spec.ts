import {
  compressionRatio,
  dropWordsIn,
  filterHallucinations,
  MAX_COMPRESSION_RATIO,
} from './hallucination.util';
import type { TimedSegment } from './segment-chunker.util';

const seg = (startS: number, endS: number, text: string): TimedSegment => ({
  text,
  startMs: Math.round(startS * 1000),
  endMs: Math.round(endS * 1000),
});

const loop = (phrase: string, times: number) =>
  Array.from({ length: times }, () => phrase).join(' ');

// Real transcripts from the test files (Whisper large-v3-turbo via speaches).
const pumpSentence = 'Here is the sound of the new pump running at full speed.';

/** One sentence, then 60 s of noise, with the vocabulary prompt: loops inside segments. */
const pumpWithPrompt = [
  seg(0, 3.4, pumpSentence),
  seg(30, 60, 'Kessrow Bay, ' + loop('Zorblax, Petalwing,', 30)),
  seg(60, 63.6, loop('Zorblax, Petalwing,', 28)),
];

/** The same file without a prompt: the sentence repeated, timed past the 63.6 s end. */
const pumpWithoutPrompt = [
  seg(0, 3.4, pumpSentence),
  seg(30, 37, pumpSentence),
  seg(37, 45, pumpSentence),
  seg(45, 52, pumpSentence),
  seg(52, 59, pumpSentence),
  seg(59, 63, pumpSentence),
  seg(63, 67, pumpSentence),
  seg(67, 72, pumpSentence),
  seg(72, 77, pumpSentence),
  seg(77, 81, pumpSentence),
];

/** Real speech that must survive. */
const supportCall = [
  seg(
    0,
    5.7,
    'Welcome to the weekly Zorblax support call. Today we review customer feedback about the',
  ),
  seg(
    5.7,
    11.3,
    'Petalwing drones installed at the Kessrow Bay greenhouse. There are three tickets on the agenda,',
  ),
  seg(
    22.9,
    26.3,
    'Honestly, this is unacceptable. The Petalwing firmware update broke pollination in three',
  ),
  seg(39.7, 41.5, 'We could roll back the firmware.'),
  seg(45.2, 48.5, 'Or we send a technician from Kessrow Bay tomorrow morning.'),
  seg(
    57.8,
    68.7,
    'I really appreciate the effort everyone put in, and I am confident that together we will fix this for the customer.',
  ),
];
const musicBedNarration = [
  seg(
    0,
    3.1,
    'Welcome to the product walkthrough for the irrigation dashboard.',
  ),
  seg(21.7, 24.7, 'As you can hear, that was the intro music.'),
  seg(25.6, 26.7, 'Let us start the tour.'),
  seg(36.0, 36.5, 'cycle.'),
  seg(62.5, 64.1, 'the name of the person who made it.'),
];

describe('compressionRatio', () => {
  it('is low for speech and high for loops', () => {
    expect(compressionRatio(pumpSentence)).toBeLessThan(1.2);
    expect(compressionRatio(loop('Zorblax, Petalwing,', 30))).toBeGreaterThan(
      MAX_COMPRESSION_RATIO,
    );
    expect(compressionRatio('')).toBe(0);
  });
});

describe('filterHallucinations', () => {
  it('drops loops inside a segment', () => {
    const { kept, dropped } = filterHallucinations(pumpWithPrompt, 63_600);
    expect(kept.map((s) => s.text)).toEqual([pumpSentence]);
    expect(dropped.map((d) => d.reason)).toEqual([
      'repetitive-text',
      'repetitive-text',
    ]);
  });

  it('drops a sentence repeated as segment after segment, keeping the first', () => {
    const { kept, dropped } = filterHallucinations(pumpWithoutPrompt, 63_600);
    expect(kept).toEqual([pumpWithoutPrompt[0]]);
    expect(dropped).toHaveLength(9);
    // 30–63 s are repeats (the one at 63.0 s starts before the 63.6 s end); 67 s on are after the end.
    expect(dropped.filter((d) => d.reason === 'repeated-segment')).toHaveLength(
      6,
    );
  });

  it('drops segments that start after the audio ends', () => {
    const { dropped } = filterHallucinations(pumpWithoutPrompt, 63_600);
    expect(
      dropped
        .filter((d) => d.reason === 'after-end')
        .map((d) => d.segment.startMs),
    ).toEqual([67_000, 72_000, 77_000]);
  });

  it('keeps every segment of real speech', () => {
    expect(filterHallucinations(supportCall, 68_700).dropped).toEqual([]);
    expect(filterHallucinations(musicBedNarration, 64_100).dropped).toEqual([]);
  });

  it('keeps short genuine repeats', () => {
    const talk = [
      seg(0, 1, 'No.'),
      seg(1, 2, 'No.'),
      seg(2, 3, 'Yes, yes.'),
      seg(3, 4, 'Yes, yes.'),
    ];
    expect(filterHallucinations(talk, 4000).dropped).toEqual([]);
  });

  it('ignores case and punctuation when comparing repeats', () => {
    const { dropped } = filterHallucinations(
      [seg(0, 3, 'Thanks for watching!'), seg(3, 6, 'thanks for watching')],
      6000,
    );
    expect(dropped.map((d) => d.reason)).toEqual(['repeated-segment']);
  });

  it('does not apply the after-end rule without a duration', () => {
    expect(
      filterHallucinations([seg(70, 75, 'Real words here.')], 0).dropped,
    ).toEqual([]);
  });
});

describe('dropWordsIn', () => {
  it('removes words that start inside dropped segments', () => {
    const words = [
      { text: 'Here', startMs: 0, endMs: 300 },
      { text: 'pump', startMs: 2000, endMs: 2400 },
      { text: 'Zorblax', startMs: 31_000, endMs: 31_500 },
      { text: 'Petalwing', startMs: 61_000, endMs: 61_400 },
    ];
    const { dropped } = filterHallucinations(pumpWithPrompt, 63_600);
    expect(dropWordsIn(words, dropped).map((w) => w.text)).toEqual([
      'Here',
      'pump',
    ]);
  });

  it('returns the words unchanged when nothing was dropped', () => {
    const words = [{ text: 'a', startMs: 0, endMs: 1 }];
    expect(dropWordsIn(words, [])).toBe(words);
  });
});
