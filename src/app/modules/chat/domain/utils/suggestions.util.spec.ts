import {
  cosine,
  dropNearDuplicates,
  inventorySuggestions,
  MAX_SUGGESTION_CHARS,
  parseSuggestions,
  suggestionsContext,
} from './suggestions.util';

describe('parseSuggestions', () => {
  const q = 'How many days of leave do we get?';

  it('reads every usable suggestion, in order', () => {
    expect(
      parseSuggestions(
        '{"suggestions":["Can leave carry over?","What about sick leave?","Who approves leave?","Extra one"]}',
        [q],
      ),
    ).toEqual([
      'Can leave carry over?',
      'What about sick leave?',
      'Who approves leave?',
      'Extra one',
    ]);
  });

  it('drops asked questions, duplicates, blanks, non-strings and over-long items', () => {
    const long = 'x'.repeat(MAX_SUGGESTION_CHARS + 1);
    expect(
      parseSuggestions(
        JSON.stringify({
          suggestions: [
            'how many days of leave do we get',
            'Who leads the rollout?',
            'Can leave carry over?',
            'can leave carry over',
            '  ',
            42,
            long,
            '"Who approves leave?"',
          ],
        }),
        [q, 'who leads the rollout'],
      ),
    ).toEqual(['Can leave carry over?', 'Who approves leave?']);
  });

  it('gives nothing for bad output', () => {
    expect(parseSuggestions('not json', [q])).toEqual([]);
    expect(parseSuggestions('{"suggestions":"one"}', [q])).toEqual([]);
    expect(parseSuggestions('{}', [q])).toEqual([]);
  });
});

describe('cosine', () => {
  it('is 1 for the same direction, 0 for orthogonal or empty vectors', () => {
    expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([0, 0], [1, 1])).toBe(0);
  });
});

describe('dropNearDuplicates', () => {
  // A fake embedding: each text maps to a fixed 2-d direction.
  const directions: Record<string, number[]> = {
    'what is Zip Up My Fly about?': [1, 0],
    'What is "Zip Up My Fly" about?': [0.95, 0.31], // cos 0.95 to the asked one
    'Who shares the car?': [0, 1], // cos 0 to the asked one
    'Who rides in the car?': [0.2, 0.98], // cos 0.98 to the kept one above
  };
  const embed = (texts: string[]) =>
    Promise.resolve(texts.map((t) => directions[t]));

  it('drops a reworded asked question and a near copy of a kept suggestion', async () => {
    const out = await dropNearDuplicates(
      [
        'What is "Zip Up My Fly" about?',
        'Who shares the car?',
        'Who rides in the car?',
      ],
      ['what is Zip Up My Fly about?'],
      embed,
      0.6,
    );
    expect(out).toEqual(['Who shares the car?']);
  });

  it('keeps distinct suggestions in order, up to the maximum', async () => {
    const out = await dropNearDuplicates(
      ['Who shares the car?', 'What is "Zip Up My Fly" about?'],
      [],
      embed,
      0.99,
      1,
    );
    expect(out).toEqual(['Who shares the car?']);
  });

  it('does not call the embedder with nothing to check', async () => {
    const spy = jest.fn(embed);
    expect(await dropNearDuplicates([], ['q'], spy)).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('inventorySuggestions', () => {
  it('suggests summarizing up to three listed items, in order', () => {
    const item = (filename: string) => ({
      filename,
      modality: 'audio',
      durationMs: 0,
      scope: 'library',
    });
    expect(
      inventorySuggestions([
        item('a.mp3'),
        item('b.wav'),
        item('c.txt'),
        item('d.mp4'),
      ]),
    ).toEqual(['Summarize a.mp3', 'Summarize b.wav', 'Summarize c.txt']);
    expect(inventorySuggestions([])).toEqual([]);
  });
});

describe('suggestionsContext', () => {
  it('includes the exchange, the excerpts and everything already asked', () => {
    const ctx = suggestionsContext(
      'Q?',
      'A.',
      [{ filename: 'policy.txt', content: 'Line one.\n\nLine two.' }],
      ['Earlier?'],
    );
    expect(ctx).toBe(
      'Question: Q?\n\nAnswer: A.\n\nExcerpts:\n[1] policy.txt: Line one. Line two.\n\n' +
        'Already asked (do not suggest these again, even reworded):\n- Q?\n- Earlier?',
    );
  });
});
