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
    expect(namedItems('Tell me about "Paper Lantern"', docs)).toEqual([
      'song',
    ]);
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
});
