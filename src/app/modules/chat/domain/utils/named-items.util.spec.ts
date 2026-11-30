import { namedItems } from './named-items.util';

const docs = [
  { id: 'soa', filename: 'Velora Oct SOA.pdf' },
  { id: 'song', filename: 'Paper Lantern.mp3' },
  { id: 'notes', filename: 'notes.txt' },
  { id: 'notes2', filename: 'notes v2.txt' },
  { id: 'vid', filename: 'tidepool.mp4' },
  { id: 'abc', filename: 'abc.wav' },
];

describe('namedItems', () => {
  it('finds a name with or without its extension, any case or quotes', () => {
    expect(namedItems('Summarize Velora Oct SOA.pdf', docs)).toEqual(['soa']);
    expect(
      namedItems('what are the key points of velora oct soa?', docs),
    ).toEqual(['soa']);
    expect(namedItems('Tell me about "Paper Lantern"', docs)).toEqual(['song']);
    expect(namedItems('what is tidepool about?', docs)).toEqual(['vid']);
  });

  it('matches whole words only', () => {
    expect(namedItems('the tidepool19 clip', docs)).toEqual([]);
    expect(namedItems('a paper lanterns anthem', docs)).toEqual([]);
  });

  it('prefers the longer name, but finds both when both are named', () => {
    expect(namedItems('summarize notes v2', docs)).toEqual(['notes2']);
    expect(namedItems('compare notes.txt and notes v2.txt', docs)).toEqual([
      'notes2',
      'notes',
    ]);
  });

  it('needs the extension for very short names', () => {
    expect(namedItems('learn your abc', docs)).toEqual([]);
    expect(namedItems('play abc.wav', docs)).toEqual(['abc']);
  });

  it('finds several items, and none when none is named', () => {
    expect(
      namedItems('compare Paper Lantern.mp3 with tidepool.mp4', docs).sort(),
    ).toEqual(['song', 'vid']);
    expect(namedItems('how many days of leave do we get?', docs)).toEqual([]);
  });

  describe('by a part of a "Title - Artist" name', () => {
    const songs = [
      ...docs,
      { id: 'et', filename: 'Quiet Harbor - The Tidewells.mp3' },
      { id: 'live', filename: 'Halcyon Skies - Live (Official Video).mp3' },
      { id: 'mix', filename: 'Kessrow - Demo.wav' },
    ];

    it('finds a song by its title or its artist alone', () => {
      expect(namedItems('what are the lyrics of Quiet Harbor?', songs)).toEqual(
        ['et'],
      );
      expect(namedItems('which song is by The Tidewells?', songs)).toEqual([
        'et',
      ]);
      expect(namedItems('play quiet harbor - the tidewells', songs)).toEqual([
        'et',
      ]);
    });

    it('finds both songs of a comparison, whatever the order', () => {
      expect(
        namedItems(
          'Compare the songs Paper Lantern and Quiet Harbor.',
          songs,
        ).sort(),
      ).toEqual(['et', 'song']);
      expect(
        namedItems('Quiet Harbor vs Paper Lantern?', songs).sort(),
      ).toEqual(['et', 'song']);
    });

    it('ignores bracketed and generic parts', () => {
      expect(namedItems('is there an official video?', songs)).toEqual([]);
      expect(namedItems('was it recorded live?', songs)).toEqual([]);
      expect(namedItems('play the demo', songs)).toEqual([]);
      expect(namedItems('tell me about Halcyon Skies', songs)).toEqual([
        'live',
      ]);
      expect(namedItems('what is Kessrow about?', songs)).toEqual(['mix']);
    });

    it('still needs whole words', () => {
      expect(namedItems('quiet harbor too much at work', songs)).toEqual([
        'et',
      ]);
      expect(namedItems('everybody talked about it', songs)).toEqual([]);
    });
  });
});
