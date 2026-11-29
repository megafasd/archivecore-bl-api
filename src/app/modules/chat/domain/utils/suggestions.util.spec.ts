import {
  aboutFiles,
  CONVERSATION_SUGGESTIONS_PROMPT,
  cosine,
  dropNearDuplicates,
  inventorySuggestions,
  namesUnreferencedItem,
  newContentWords,
  SUGGESTION_DUPLICATE_SIMILARITY,
  SUGGESTION_SAME_ALWAYS,
  MAX_SUGGESTION_CHARS,
  parseSuggestions,
  SUGGESTIONS_PROMPT,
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
      { threshold: 0.6 },
    );
    expect(out).toEqual(['Who shares the car?']);
  });

  it('keeps distinct suggestions in order, up to the maximum', async () => {
    const out = await dropNearDuplicates(
      ['Who shares the car?', 'What is "Zip Up My Fly" about?'],
      [],
      embed,
      { threshold: 0.99, max: 1 },
    );
    expect(out).toEqual(['Who shares the car?']);
  });

  it('drops questions about the archive list, saying why', async () => {
    const vectors: Record<string, number[]> = {
      'What files have I uploaded?': [0, 0, 1],
      'What other songs are in my archive?': [0, 0.3, 0.95], // cos 0.95 to the anchor
      'Who shares the car?': [0, 1, 0],
      'Is the car his?': [0.6, 0.8, 0], // close to nothing (cos 0.8 to the kept one, below 0.9)
    };
    const drops: string[] = [];
    const out = await dropNearDuplicates(
      [
        'What other songs are in my archive?',
        'Who shares the car?',
        'Is the car his?',
      ],
      [],
      (texts) => Promise.resolve(texts.map((t) => vectors[t])),
      {
        threshold: 0.9,
        avoid: ['What files have I uploaded?'],
        avoidThreshold: 0.65,
        onDrop: (text, reason, sim, matched) =>
          drops.push(`${reason}: ${text} ~ ${matched} ${sim.toFixed(2)}`),
      },
    );
    expect(out).toEqual(['Who shares the car?', 'Is the car his?']);
    expect(drops).toEqual([
      'archive: What other songs are in my archive? ~ What files have I uploaded? 0.95',
    ]);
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

describe('SUGGESTIONS_PROMPT', () => {
  it('rules out questions about the collection itself', () => {
    expect(SUGGESTIONS_PROMPT).toContain(
      'Never ask about the collection itself',
    );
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

describe('suggestionsContext without excerpts', () => {
  it('is the exchange and what was asked, with no excerpts section', () => {
    expect(
      suggestionsContext('What is 12 times 7?', '84.', [], ['Earlier?']),
    ).toBe(
      'Question: What is 12 times 7?\n\nAnswer: 84.\n\n' +
        'Already asked (do not suggest these again, even reworded):\n- What is 12 times 7?\n- Earlier?',
    );
  });
});

describe('CONVERSATION_SUGGESTIONS_PROMPT', () => {
  it('keeps to the conversation, never the files, and stays quiet on small talk', () => {
    expect(CONVERSATION_SUGGESTIONS_PROMPT).toContain(
      'continuing the topic of the conversation',
    );
    expect(CONVERSATION_SUGGESTIONS_PROMPT).toContain(
      "Never mention the user's files",
    );
    expect(CONVERSATION_SUGGESTIONS_PROMPT).toContain(
      'only greetings, thanks or small talk, reply with an empty list',
    );
  });
});

describe('aboutFiles', () => {
  it("spots follow-ups about the user's files, not the verb 'file'", () => {
    expect(aboutFiles('How can I help you with your documents?')).toBe(true);
    expect(aboutFiles('Do you need help analyzing your data?')).toBe(true);
    expect(aboutFiles('Can you summarize the files?')).toBe(true);
    expect(aboutFiles('What did I upload last week?')).toBe(true);
    expect(aboutFiles('How do I file a claim?')).toBe(false);
    expect(aboutFiles('Why was Canberra chosen as the capital?')).toBe(false);
  });
});

describe('namesUnreferencedItem', () => {
  const referenced = ['Paper Lantern.mp3', 'zorblax_leave-policy.txt'];

  it('allows suggestions that name no item or only referenced ones', () => {
    expect(
      namesUnreferencedItem('What does summer shade mean?', referenced),
    ).toBe(false);
    expect(
      namesUnreferencedItem('Summarize Paper Lantern.mp3', referenced),
    ).toBe(false);
    expect(
      namesUnreferencedItem(
        'Does ZORBLAX_LEAVE-POLICY.TXT cover part-timers?',
        referenced,
      ),
    ).toBe(false);
  });

  it('flags a suggestion naming an item the chat has not referenced', () => {
    expect(
      namesUnreferencedItem('Summarize q3_kickoff-call.wav', referenced),
    ).toBe(true);
    expect(
      namesUnreferencedItem(
        'Compare Paper Lantern.mp3 with touch.mp3',
        referenced,
      ),
    ).toBe(true);
    expect(
      namesUnreferencedItem('What is in superLover.mp3?', ['Lover.mp3']),
    ).toBe(true);
  });
});

describe('the duplicate rule on measured pairs', () => {
  // [suggestion, question already asked, cosine measured with the app's
  //  embedding model, is it really the same question?]
  const pairs: [string, string, number, boolean][] = [
    [
      'What time does the weekly sync start?',
      'where is the weekly sync?',
      0.911,
      false,
    ],
    [
      'Is there an agenda for the weekly sync?',
      'where is the weekly sync?',
      0.864,
      false,
    ],
    [
      'How are unused leave days calculated at year-end?',
      'What is the maximum carry-over limit for unused leave?',
      0.801,
      false,
    ],
    [
      'Can Zorblax employees carry over more than 5 unused leave days?',
      'How many days of paid annual leave do Zorblax employees get?',
      0.815,
      false,
    ],
    [
      'Can part-time Zorblax employees carry over unused leave?',
      'How many days of paid annual leave do Zorblax employees get?',
      0.769,
      false,
    ],
    [
      'What happens to leave if an employee quits Zorblax?',
      'How many days of paid annual leave do Zorblax employees get?',
      0.752,
      false,
    ],
    [
      'What is Paper Lantern about?',
      'what is Paper Lantern by Lorde about?',
      0.889,
      true,
    ],
    [
      'What is the song Paper Lantern.mp3 about?',
      'what is Paper Lantern by Lorde about?',
      0.852,
      true,
    ],
    [
      'Can you summarize Paper Lantern?',
      'Summarize Paper Lantern.mp3.',
      0.782,
      true,
    ],
    ['Who is in charge of the rollout?', 'who leads the rollout?', 0.936, true],
    [
      'How does the narrator really feel?',
      "What is the narrator's true feeling?",
      0.931,
      true,
    ],
    [
      'What is "Zip Up My Fly" about?',
      'What is the song Zip Up My Fly by Malcolm Todd about?',
      0.788,
      true,
    ],
  ];
  const isDuplicate = (s: string, a: string, sim: number) =>
    sim >= SUGGESTION_SAME_ALWAYS ||
    (sim >= SUGGESTION_DUPLICATE_SIMILARITY &&
      newContentWords(s, a).length === 0);

  it.each(pairs)('"%s" vs "%s" (%s): duplicate = %s', (s, a, sim, same) => {
    expect(isDuplicate(s, a, sim)).toBe(same);
  });

  it('names what a different question asks for', () => {
    expect(
      newContentWords(
        'What time does the weekly sync start?',
        'where is the weekly sync?',
      ).sort(),
    ).toEqual(['start', 'time']);
    expect(
      newContentWords(
        'Can you summarize Paper Lantern?',
        'Summarize Paper Lantern.mp3.',
      ),
    ).toEqual([]);
  });
});

describe('newContentWords', () => {
  it('keeps a single digit as a new word, drops a single letter', () => {
    expect(
      newContentWords('Can I carry over 5 days?', 'Can I carry over days?'),
    ).toEqual(['5']);
    expect(
      newContentWords(
        "What is the narrator's mood?",
        'What is the narrator mood?',
      ),
    ).toEqual([]);
  });
});
