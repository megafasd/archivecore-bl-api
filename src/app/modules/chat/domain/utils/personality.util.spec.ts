import {
  PERSONALITY_IDS,
  STYLE,
  SYSTEM_PROMPT,
  systemPrompt,
} from './personality.util';

describe('systemPrompt', () => {
  it('is the plain system prompt for neutral and by default', () => {
    expect(systemPrompt('neutral')).toBe(SYSTEM_PROMPT);
    expect(systemPrompt()).toBe(SYSTEM_PROMPT);
  });

  it.each(PERSONALITY_IDS.filter((p) => p !== 'neutral'))(
    'adds the %s style block after the shared rules',
    (p) => {
      const prompt = systemPrompt(p);
      expect(prompt.startsWith(SYSTEM_PROMPT)).toBe(true);
      expect(prompt).toContain(STYLE[p]);
      expect(prompt).toContain('Style only:');
    },
  );

  it('tells the model not to talk about how it got the information', () => {
    expect(SYSTEM_PROMPT).toContain(
      'Never use the words excerpt, passage, transcript, search, result, provided, label or header',
    );
    expect(SYSTEM_PROMPT).toContain('Never repeat these header labels');
    // The internal word is gone from the prompt the model reads.
    expect(
      SYSTEM_PROMPT.replace('Never use the words excerpt', ''),
    ).not.toMatch(/excerpt/i);
  });

  it('tells the model how to answer from the inventory list', () => {
    expect(SYSTEM_PROMPT).toContain(
      'Answer questions about what is available from that list',
    );
  });

  it('tells the model to speak of items as the user knows them, photos by filename', () => {
    expect(SYSTEM_PROMPT).toContain(
      '"your photo DSCF0973.JPG", "the song Paper Lantern"',
    );
    expect(SYSTEM_PROMPT).toContain(
      'never write "image 1" or "the first image"',
    );
  });

  it('tells the model it cannot judge the sound of a voice', () => {
    expect(SYSTEM_PROMPT).toContain('You never hear audio');
    expect(SYSTEM_PROMPT).toContain('human or synthetic');
  });
});
