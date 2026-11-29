import { embeddingInput } from './embedding-input.util';

describe('embeddingInput', () => {
  it('puts the file name before the content', () => {
    expect(embeddingInput('Velora Oct SOA.pdf', 'Total due: 12,400')).toBe(
      'File: Velora Oct SOA.pdf\nTotal due: 12,400',
    );
  });

  it('is the content alone when there is no name', () => {
    expect(embeddingInput('  ', 'x')).toBe('x');
  });
});
