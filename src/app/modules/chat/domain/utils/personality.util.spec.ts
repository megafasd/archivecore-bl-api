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

  it('tells the model not to name its sources', () => {
    expect(SYSTEM_PROMPT).toContain('never use the words "transcript", "file"');
  });

  it('tells the model how to answer from the inventory list', () => {
    expect(SYSTEM_PROMPT).toContain(
      'Answer questions about what is available from that list',
    );
  });

  it('tells the model to name items by their filename', () => {
    expect(SYSTEM_PROMPT).toContain('Refer to an item by its filename');
  });

  it('tells the model it cannot judge the sound of a voice', () => {
    expect(SYSTEM_PROMPT).toContain('You never hear audio');
    expect(SYSTEM_PROMPT).toContain('human or synthetic');
  });
});
