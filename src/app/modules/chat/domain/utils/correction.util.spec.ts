import {
  bestMatches,
  cleanPhrase,
  contextAround,
  isStrongMatch,
  locatePhrase,
} from './correction.util';

// From the song's real transcript (chunk 0:29-0:59).
const verse =
  "Kickin' Taylor can't stand Slur the words during the first dance Startin' first fight with the best man " +
  "Yeah, it's down in the band Took a boot to the top of my mind I fell out of bed into a suit and tie";

describe('locatePhrase', () => {
  it('aligns a corrected phrase with the misheard one', () => {
    const [m, ...rest] = locatePhrase(verse, '', "'top of my lip'");
    expect(rest).toEqual([]);
    expect(m.before).toBe('top of my mind');
    expect(m.after).toBe('top of my lip');
    expect(verse.slice(m.start, m.end)).toBe('top of my mind');
  });

  it('aligns a whole corrected line', () => {
    const [m] = locatePhrase(
      verse,
      'top of my mind',
      'Took a boot to the top of my lip',
    );
    expect(m.before).toBe('Took a boot to the top of my mind');
    expect(m.after).toBe('Took a boot to the top of my lip');
  });

  it('replaces a single wrong word exactly', () => {
    const [m] = locatePhrase(verse, 'mind', 'lip');
    expect(m).toMatchObject({ before: 'mind', after: 'lip' });
  });

  it('ignores case and punctuation in the wrong phrase', () => {
    expect(
      locatePhrase(verse, '"Top of my MIND!"', 'top of my lip')[0].before,
    ).toBe('top of my mind');
  });

  it('returns every occurrence of a repeated line', () => {
    const chorus =
      "I'm just a good guy for a one night. I'm just a good guy for a one night.";
    const ms = locatePhrase(chorus, '', 'a good guy for a one night stand');
    expect(ms).toHaveLength(2);
    // The added word does not swallow the next sentence's "I'm".
    expect(ms.map((m) => m.before)).toEqual([
      'a good guy for a one night',
      'a good guy for a one night',
    ]);
  });

  it('handles a correction that drops a word', () => {
    const [m] = locatePhrase(
      'he took a big boot to the top of my mind today',
      '',
      'took a boot to the top of my lip',
    );
    expect(m.before).toBe('took a big boot to the top of my mind');
  });

  it('prefers the window containing the wrong phrase', () => {
    const text = 'top of my head and later the top of my mind';
    const [m, ...rest] = locatePhrase(text, 'mind', 'top of my lip');
    expect(rest).toEqual([]);
    expect(m.before).toBe('top of my mind');
  });

  it('finds nothing when the correction does not fit the text', () => {
    expect(locatePhrase(verse, '', 'the chorus is about loneliness')).toEqual(
      [],
    );
    expect(locatePhrase(verse, 'saxophone', 'trumpet')).toEqual([]);
    expect(locatePhrase(verse, '', 'lip')).toEqual([]); // one word and no wrong phrase: ambiguous
  });

  it('only proposes the still-wrong copy when one was already fixed', () => {
    const text = 'top of my lip, they said. Later: top of my mind again.';
    const ms = locatePhrase(text, 'top of my mind', 'top of my lip');
    expect(ms.map((m) => m.before)).toEqual(['top of my mind']);
    expect(locatePhrase(text, '', 'top of my lip')).toEqual([]);
  });

  it('does not propose a change that changes nothing', () => {
    expect(locatePhrase(verse, 'top of my mind', 'top of my mind')).toEqual([]);
  });
});

describe('cleanPhrase', () => {
  it('strips wrapping quotes and trailing punctuation', () => {
    expect(cleanPhrase(" 'top of my lip'. ")).toBe('top of my lip');
    expect(cleanPhrase('“Took a boot”')).toBe('Took a boot');
  });
});

describe('contextAround', () => {
  it('shows the match with surrounding text', () => {
    const [m] = locatePhrase(verse, '', 'top of my lip');
    const ctx = contextAround(verse, m, 20);
    expect(ctx).toContain('top of my mind');
    expect(ctx.startsWith('…')).toBe(true);
  });

  it('replaces the exact wrong words when the correction differs too much to align', () => {
    const text =
      'My toxicological moxie Is hard to resist Or derves, I loafer, my loafers';
    expect(
      locatePhrase(text, 'Or derves', "Hors d'oeuvres").map((m) => [
        m.before,
        m.after,
      ]),
    ).toEqual([['Or derves', "Hors d'oeuvres"]]);
  });

  it('aligns by characters, so a near line does not win', () => {
    const verse =
      "Kickin' Taylor can't stand Slur the words. Just might trick it till I can't stand";
    expect(
      locatePhrase(verse, '', "Kicking tables, can't stand").map(
        (m) => m.before,
      ),
    ).toEqual(["Kickin' Taylor can't stand"]);
  });

  it('does not swallow a neighbouring word', () => {
    const verse = "For music don't pay for can't tuna and rice I just might";
    expect(
      locatePhrase(verse, '', 'can of tuna and rice').map((m) => m.before),
    ).toEqual(["can't tuna and rice"]);
  });

  it('ignores a wrong phrase that looks nothing like the correction', () => {
    expect(
      locatePhrase(
        'Took a boot to the top of my mind',
        'top of my mind',
        'can of tuna and rice',
      ),
    ).toEqual([]);
  });

  it('keeps the best fit across chunks', () => {
    const chunks = [
      "Kickin' Taylor can't stand Slur the words",
      "Just might trick it till I can't stand",
    ];
    const all = chunks.flatMap((c) =>
      locatePhrase(c, '', "Kicking tables, can't stand"),
    );
    expect(bestMatches(all).map((m) => m.before)).toEqual([
      "Kickin' Taylor can't stand",
    ]);
  });
});

describe('isStrongMatch', () => {
  it('holds the wrong words (score under the penalty) or not', () => {
    const strong = locatePhrase(
      "Some call that superficial, don't wanna touch the color",
      'color',
      "don't wanna touch the cover",
    );
    expect(strong.map(isStrongMatch)).toEqual([true]);
    expect(isStrongMatch({ score: 1004 })).toBe(false);
  });
});
