import { describeTone } from './ollama.service';

describe('describeTone', () => {
  it('adds nothing for a neutral, unemotional passage', () => {
    expect(describeTone({ sentiment: 'neutral', emotion: 'none' })).toBe('');
    expect(describeTone({ sentiment: 'neutral', emotion: 'calm' })).toBe('');
  });

  it('names sentiment and emotion when they stand out', () => {
    expect(describeTone({ sentiment: 'negative', emotion: 'frustrated' })).toBe(
      'Tone: negative, frustrated',
    );
    expect(describeTone({ sentiment: 'neutral', emotion: 'confused' })).toBe(
      'Tone: neutral, confused',
    );
  });

  it('keeps a clear sentiment even without an emotion', () => {
    expect(describeTone({ sentiment: 'positive', emotion: 'none' })).toBe(
      'Tone: positive',
    );
  });
});
