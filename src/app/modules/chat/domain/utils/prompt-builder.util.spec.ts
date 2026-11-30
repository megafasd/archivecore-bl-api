import { countTokens } from 'src/app/common/utils/token-count.util';
import {
  attachImages,
  buildPrompt,
  ContextHit,
  conversationNote,
  formatMs,
  HistoryTurn,
  INVENTORY_HEADING,
  INVENTORY_LIST_MAX,
  INVENTORY_NOTE,
  InventoryItem,
  mentionNote,
  NO_CONTEXT_NOTE,
  NO_INVENTORY_LINE,
  PromptInput,
  withPictures,
} from './prompt-builder.util';

const hit = (
  i: number,
  words = 50,
  extra: Partial<ContextHit> = {},
): ContextHit => ({
  chunkId: `c${i}`,
  documentId: `d${i}`,
  filename: `file${i}.txt`,
  modality: 'text',
  content: Array.from({ length: words }, (_, w) => `word${i}_${w}`).join(' '),
  startMs: -1,
  endMs: -1,
  similarity: 0.9 - i * 0.01,
  ...extra,
});

const turns = (n: number): HistoryTurn[] =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `turn ${i} `.repeat(20),
  }));

const base = (over: Partial<PromptInput> = {}): PromptInput => ({
  system: 'You are helpful.',
  history: [],
  hits: [],
  question: 'What is up?',
  budgetTokens: 4000,
  count: countTokens,
  ...over,
});

/** Real token count of what will be sent, with the same per-message overhead. */
const actual = (p: ReturnType<typeof buildPrompt>) =>
  p.messages.reduce((sum, m) => sum + countTokens(m.content) + 4, 0);

describe('buildPrompt', () => {
  it('sends just system + question when nothing was retrieved', () => {
    const p = buildPrompt(base());
    expect(p.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(p.messages[1].content).toBe(`What is up?

${NO_CONTEXT_NOTE}`);
    expect(p.used).toEqual([]);
  });

  it('numbers used hits from 1 in rank order and embeds them in the user message', () => {
    const p = buildPrompt(base({ hits: [hit(1), hit(2)] }));
    expect(p.used.map((h) => [h.n, h.chunkId])).toEqual([
      [1, 'c1'],
      [2, 'c2'],
    ]);
    const user = p.messages.at(-1)!.content;
    expect(user).toContain('[1] file1.txt (text)');
    expect(user).toContain('[2] file2.txt (text)');
    expect(user.endsWith('Question: What is up?')).toBe(true);
  });

  it('stays within the budget and drops what does not fit', () => {
    const hits = Array.from({ length: 30 }, (_, i) => hit(i, 120));
    const p = buildPrompt(
      base({ hits, history: turns(20), budgetTokens: 2000 }),
    );
    expect(p.dropped.length).toBeGreaterThan(0);
    expect(p.used.length + p.dropped.length).toBe(30);
    expect(actual(p)).toBeLessThanOrEqual(2000);
    expect(p.estimatedTokens).toBeLessThanOrEqual(2000);
    // The estimate tracks the real count closely.
    expect(Math.abs(p.estimatedTokens - actual(p))).toBeLessThan(40);
  });

  it('keeps the most recent history and never starts it with an assistant turn', () => {
    const p = buildPrompt(base({ history: turns(40), budgetTokens: 1200 }));
    expect(p.historyTurns).toBeGreaterThan(0);
    expect(p.historyTurns).toBeLessThan(40);
    expect(p.messages[1].role).toBe('user');
    expect(p.messages.at(-2)!.content).toContain('turn 39');
  });

  it('reserves room for history even when context could fill everything', () => {
    const hits = Array.from({ length: 50 }, (_, i) => hit(i, 120));
    const p = buildPrompt(
      base({ hits, history: turns(6), budgetTokens: 3000 }),
    );
    expect(p.historyTurns).toBe(6);
  });

  describe('pictures', () => {
    const video = (i: number, extra: Partial<ContextHit> = {}) =>
      hit(i, 20, {
        hasFrame: true,
        startMs: 90_000,
        endMs: 130_000,
        modality: 'video',
        ...extra,
      });

    it('counts a picture and labels the excerpt it belongs to', () => {
      const p = buildPrompt(base({ hits: [video(1)], tokensPerImage: 300 }));
      expect(p.used[0].imageIndex).toBe(1);
      expect(p.messages.at(-1)!.content).toContain(
        '[1] file1.txt (video @ 1:30–2:10) — picture attached (1)',
      );
      expect(p.estimatedTokens).toBeGreaterThan(300);
      // buildPrompt never attaches pictures itself; the caller loads them.
      expect(p.messages.at(-1)!.images).toBeUndefined();
    });

    it('gives pictures only to the items the user points at, when there are any', () => {
      const photo = hit(1, 20, {
        hasFrame: true,
        modality: 'image',
        focus: true,
      });
      const p = buildPrompt(
        base({ hits: [photo, video(2), video(3)], tokensPerImage: 100 }),
      );
      expect(p.used.map((h) => [h.chunkId, h.imageIndex ?? null])).toEqual([
        ['c1', 1],
        ['c2', null],
        ['c3', null],
      ]);
      // Without a pointed-at item, the best hits get pictures as before.
      const q = buildPrompt(
        base({ hits: [video(2), video(3)], tokensPerImage: 100 }),
      );
      expect(q.used.map((h) => h.imageIndex)).toEqual([1, 2]);
    });

    it('numbers pictures by attachment order, skipping excerpts without one', () => {
      const p = buildPrompt(
        base({
          hits: [video(1), hit(2), video(3)],
          tokensPerImage: 50,
        }),
      );
      expect(p.used.map((h) => [h.n, h.imageIndex])).toEqual([
        [1, 1],
        [2, undefined],
        [3, 2],
      ]);
      expect(withPictures(p.used).map((h) => h.chunkId)).toEqual(['c1', 'c3']);
      const user = p.messages.at(-1)!.content;
      expect(user).toContain(
        '[3] file3.txt (video @ 1:30–2:10) — picture attached (2)',
      );
      expect(user).not.toContain('[2] file2.txt (text) — picture');
    });

    it('gives pictures only to the best excerpts, up to maxImages', () => {
      const p = buildPrompt(
        base({
          hits: [video(1), video(2), video(3)],
          tokensPerImage: 10,
          maxImages: 2,
        }),
      );
      expect(p.used.map((h) => h.imageIndex)).toEqual([1, 2, undefined]);
    });

    it('sends an excerpt without its picture when only that fits', () => {
      const p = buildPrompt(base({ hits: [video(1)], tokensPerImage: 10_000 }));
      expect(p.used.map((h) => [h.chunkId, h.imageIndex])).toEqual([
        ['c1', undefined],
      ]);
      expect(withPictures(p.used)).toEqual([]);
    });

    it('attachImages puts the loaded pictures on the final user message', () => {
      const p = buildPrompt(base({ hits: [video(1)], tokensPerImage: 10 }));
      const sent = attachImages(p, ['AAAA']);
      expect(sent.messages.at(-1)!.images).toEqual(['AAAA']);
      expect(attachImages(p, [])).toBe(p);
    });
  });

  it('shows the PDF page of an excerpt', () => {
    const p = buildPrompt(base({ hits: [hit(1, 20, { page: 3 })] }));
    expect(p.messages.at(-1)!.content).toContain('[1] file1.txt (text, p. 3)');
  });

  it('fences the excerpts off from the question', () => {
    const user = buildPrompt(base({ hits: [hit(1)] })).messages.at(-1)!.content;
    expect(user).toMatch(/<files>\n\[1\][\s\S]*<\/files>\n\nQuestion: /);
  });
});

describe('user corrections in the prompt', () => {
  const song = (i: number, extra: Partial<ContextHit> = {}): ContextHit =>
    hit(i, 20, {
      documentId: 'song',
      filename: 'band.mp3',
      modality: 'audio',
      startMs: i * 30_000,
      endMs: (i + 1) * 30_000,
      ...extra,
    });

  it("adds the file's note once, under its first excerpt", () => {
    const note = 'Artist: Ivo Brandt';
    const p = buildPrompt(
      base({ hits: [song(0, { note }), song(1, { note }), hit(5)] }),
    );
    const user = p.messages.at(-1)!.content;
    expect(
      user.split(`Note from the user about this item: ${note}`),
    ).toHaveLength(2);
    expect(user).toMatch(
      /\[1\] band\.mp3[^\n]*\nNote from the user about this item/,
    );
    expect(p.used.map((h) => h.showNote)).toEqual([true, false, false]);
  });

  it('marks corrected excerpts', () => {
    const p = buildPrompt(
      base({ hits: [song(0, { edited: true }), hit(5, 50, { edited: true })] }),
    );
    const user = p.messages.at(-1)!.content;
    expect(user).toContain(
      'band.mp3 (audio @ 0:00–0:30) (wording corrected by the user)',
    );
    expect(user).toContain('file5.txt (text) (wording corrected by the user)');
  });

  it('marks excerpts from a file the user sent', () => {
    const p = buildPrompt(base({ hits: [song(0, { focus: true }), hit(5)] }));
    const user = p.messages.at(-1)!.content;
    // The header carries no tag the model could copy; the focus line names it.
    expect(user).toContain('[1] band.mp3 (audio @ 0:00–0:30)\n');
    expect(user).toContain('[2] file5.txt (text)\n');
    expect(user).toContain(
      'The question is about band.mp3, which the user sent. Answer from it; use the rest only if it clearly helps.',
    );
    expect(user.endsWith('Question: What is up?')).toBe(true);
  });

  it('relabels the low-confidence marker without the word transcript', () => {
    const p = buildPrompt(
      base({
        hits: [song(0, { content: 'la la\nTranscript: low confidence' })],
      }),
    );
    const user = p.messages.at(-1)!.content;
    expect(user).toContain('la la\nAccuracy: low confidence');
    expect(user).not.toContain('Transcript:');
  });

  it('speaks of the user’s files, never of excerpts', () => {
    expect(NO_CONTEXT_NOTE).toBe(
      '(Nothing the user has shared is relevant to this question. Answer without citation numbers.)',
    );
    const user = buildPrompt(base({ hits: [hit(1)] })).messages.at(-1)!.content;
    expect(user).toContain(
      'From the user’s files. Cite each fact with its number, like [1]; never mention this list, its numbers or labels.',
    );
    expect(user).not.toMatch(/excerpt/i);
  });

  describe('files that mention the question but answer nothing', () => {
    const mentions = [
      { filename: 'uat-glimmerfax-handbook.md', terms: ['Glimmerfax'] },
      { filename: 'staff.txt', terms: ['Varga', 'GFX-7781'] },
    ];

    it('say so instead of "nothing is relevant", allowing only widely known facts', () => {
      const user = buildPrompt(base({ mentions })).messages.at(-1)!.content;
      expect(user).toBe(`What is up?\n\n${mentionNote(mentions)}`);
      expect(user).not.toContain(NO_CONTEXT_NOTE);
      expect(mentionNote(mentions)).toBe(
        '(Of the user’s files, uat-glimmerfax-handbook.md mentions Glimmerfax, and staff.txt mentions Varga, GFX-7781, ' +
          'but none of what was found for this question answers it. ' +
          'Do not claim what these files do or do not contain. ' +
          'Use general knowledge only for widely known facts; Glimmerfax, Varga, GFX-7781 may be private to the user, ' +
          'so if the question is about Glimmerfax, Varga, GFX-7781 itself, say you couldn’t find the answer ' +
          'and suggest asking about uat-glimmerfax-handbook.md, staff.txt directly. Answer without citation numbers.)',
      );
    });

    it('speak of what was found, never of what a file contains, in plain words', () => {
      const one = mentionNote([
        {
          filename: 'Quiet Harbor - The Tidewells.mp3',
          terms: ['Everybody', 'Talks'],
        },
      ]);
      expect(one).toContain(
        'Of the user’s files, Quiet Harbor - The Tidewells.mp3 mentions Everybody, Talks, but none of what was found for this question answers it.',
      );
      expect(one).not.toMatch(/passage|search|excerpt/i);
      expect(one).toContain(
        'Do not claim what Quiet Harbor - The Tidewells.mp3 does or does not contain.',
      );
      expect(one).not.toMatch(/files do not cover/);
    });

    it('are ignored once an excerpt goes in, and on the inventory route', () => {
      const withHit = buildPrompt(base({ mentions, hits: [hit(1)] }));
      expect(withHit.messages.at(-1)!.content).not.toContain(
        'Of the user’s files,',
      );
      const listed = buildPrompt(
        base({
          mentions,
          inventory: [
            {
              filename: 'a.txt',
              modality: 'text',
              durationMs: 0,
              scope: 'library',
            },
          ],
        }),
      );
      expect(listed.messages.at(-1)!.content).not.toContain(
        'Of the user’s files,',
      );
    });

    it('count towards the budget', () => {
      const plain = buildPrompt(base());
      const noted = buildPrompt(base({ mentions }));
      expect(noted.estimatedTokens).toBeGreaterThan(plain.estimatedTokens);
      expect(noted.estimatedTokens).toBe(actual(noted));
    });
  });

  describe('inventory route', () => {
    const items: InventoryItem[] = [
      {
        filename: 'band.mp3',
        modality: 'audio',
        durationMs: 105_000,
        scope: 'conversation',
      },
      {
        filename: 'notes.txt',
        modality: 'text',
        durationMs: 0,
        scope: 'library',
      },
    ];

    it('lists every item instead of excerpts, without citations', () => {
      const user = buildPrompt(base({ inventory: items })).messages.at(
        -1,
      )!.content;
      expect(user).toContain(
        `${INVENTORY_HEADING}\n- band.mp3 (audio, 1:45, sent in this chat)\n- notes.txt (text)\nTotals: 2 items (1 audio, 1 text).`,
      );
      expect(user).toContain(INVENTORY_NOTE);
      expect(user).not.toContain(NO_CONTEXT_NOTE);
      expect(user.startsWith('What is up?')).toBe(true);
    });

    it('lists the newest items in full and counts all of them above the limit', () => {
      const many: InventoryItem[] = Array.from({ length: 160 }, (_, i) => ({
        filename: `f${i}.${i % 2 ? 'txt' : 'mp3'}`,
        modality: i % 2 ? 'text' : 'audio',
        durationMs: 0,
        scope: 'library',
      }));
      const user = buildPrompt(
        base({ inventory: many, budgetTokens: 100_000 }),
      ).messages.at(-1)!.content;
      expect(user).toContain(`- f${INVENTORY_LIST_MAX - 1}.txt (text)`);
      expect(user).not.toContain(`- f${INVENTORY_LIST_MAX}.mp3`);
      expect(user).toContain(
        '- …and 10 older items.\nTotals: 160 items (80 audio, 80 text).',
      );
    });

    it('says so when nothing has been shared', () => {
      const user = buildPrompt(base({ inventory: [] })).messages.at(
        -1,
      )!.content;
      expect(user).toContain(NO_INVENTORY_LINE);
    });

    it('is absent on other routes', () => {
      const user = buildPrompt(base({ hits: [hit(1)] })).messages.at(
        -1,
      )!.content;
      expect(user).not.toContain(INVENTORY_HEADING);
    });

    it('counts the list in the token estimate', () => {
      const p = buildPrompt(base({ inventory: items }));
      expect(p.estimatedTokens).toBe(actual(p));
    });
  });

  it('names no file when nothing is in scope', () => {
    const p = buildPrompt(base({ hits: [hit(1)] }));
    expect(p.messages.at(-1)!.content).not.toContain('The question is about');
  });

  it('adds nothing for blank notes or unedited chunks', () => {
    const p = buildPrompt(base({ hits: [song(0, { note: '  ' })] }));
    const user = p.messages.at(-1)!.content;
    expect(user).not.toContain('Note from the user');
    expect(user).not.toContain('corrected');
  });

  it('counts the note against the budget', () => {
    const longNote = 'word '.repeat(300);
    const hits = Array.from({ length: 8 }, (_, i) =>
      hit(i, 120, { note: longNote }),
    );
    const p = buildPrompt(base({ hits, budgetTokens: 2500 }));
    const actualTokens = p.messages.reduce(
      (s, m) => s + countTokens(m.content) + 4,
      0,
    );
    expect(actualTokens).toBeLessThanOrEqual(2500);
  });
});

describe('formatMs', () => {
  it('formats minutes and hours', () => {
    expect(formatMs(0)).toBe('0:00');
    expect(formatMs(65_000)).toBe('1:05');
    expect(formatMs(3_726_000)).toBe('1:02:06');
  });
});

describe('conversationNote', () => {
  it('lists the earlier messages in order', () => {
    const note = conversationNote([
      'What is 12 times 12?',
      'Who painted the Mona Lisa?',
    ]);
    expect(note).toContain('about this chat itself');
    expect(note).toContain(
      '1. What is 12 times 12?\n2. Who painted the Mona Lisa?',
    );
  });

  it('keeps the first 10 and the last 20 of a long chat, in their numbers', () => {
    const qs = Array.from({ length: 40 }, (_, i) => `q${i + 1}`);
    const note = conversationNote(qs);
    expect(note).toContain('1. q1\n');
    expect(note).toContain('10. q10\n…\n21. q21');
    expect(note).toContain('40. q40');
    expect(note).not.toContain('15. q15');
  });

  it('says so on the first message', () => {
    expect(conversationNote([])).toContain(
      'This is the first message of the chat.',
    );
  });

  it('replaces the "nothing shared is relevant" note in the prompt', () => {
    const p = buildPrompt({
      system: 'S',
      history: [],
      hits: [],
      question: 'What was the first thing I asked?',
      chatQuestions: ['hi'],
      budgetTokens: 4000,
      count: countTokens,
    });
    const last = p.messages.at(-1)!.content;
    expect(last).toContain('1. hi');
    expect(last).not.toContain(NO_CONTEXT_NOTE);
  });
});
