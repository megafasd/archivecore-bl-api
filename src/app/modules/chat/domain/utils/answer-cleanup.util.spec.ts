import { cleanAnswer } from './answer-cleanup.util';

const valid = new Set([1, 2]);

describe('cleanAnswer', () => {
  it('removes a copied picture label, with its brackets', () => {
    expect(
      cleanAnswer(
        'Looking at **DSCF0973.JPG** ([image 1 attached]), the mood is quiet.',
        valid,
      ),
    ).toBe('Looking at **DSCF0973.JPG**, the mood is quiet.');
    expect(
      cleanAnswer('The photo [Image 2 attached] shows a window.', valid),
    ).toBe('The photo shows a window.');
    // The header's current form, should the model copy it.
    expect(
      cleanAnswer('DSCF0973.JPG — picture attached (1) shows a window.', valid),
    ).toBe('DSCF0973.JPG shows a window.');
  });

  it('drops citation numbers that point at no excerpt, and their emptied brackets', () => {
    expect(cleanAnswer('A lasagna ([7]) on a rack [9].', valid)).toBe(
      'A lasagna on a rack.',
    );
    expect(cleanAnswer('Both ([7][8]) agree.', valid)).toBe('Both agree.');
  });

  it('keeps valid markers, grouped or not, and ordinary brackets', () => {
    expect(cleanAnswer('A window ([1]) and a street [2].', valid)).toBe(
      'A window ([1]) and a street [2].',
    );
    // Only the invalid number goes from a mixed group.
    expect(cleanAnswer('Mixed ([1][7]) stays.', valid)).toBe(
      'Mixed ([1]) stays.',
    );
    expect(
      cleanAnswer('Call print() and see [docs](https://x.y).', valid),
    ).toBe('Call print() and see [docs](https://x.y).');
  });
});
