import { spellingVariant } from './spelling-variant.util';

const ferry =
  'Harbour Ferry Schedule The Bramble Cove Ferry leaves at 6.40 every morning.';

describe('spellingVariant', () => {
  it('finds a name the recording splits differently', () => {
    expect(
      spellingVariant('When does the Bramblecove ferry leave?', [ferry]),
    ).toEqual({ wrong: 'Bramble Cove', right: 'Bramblecove' });
    expect(
      spellingVariant('Is the Ironpine wall open?', [
        'The iron pine climbing wall closes at 9 PM.',
      ]),
    ).toEqual({ wrong: 'iron pine', right: 'Ironpine' });
    expect(
      spellingVariant('Who is Professor Achterberg?', [
        'our guest is Professor Lumen Achter-berg',
      ]),
    ).toEqual({ wrong: 'Achter-berg', right: 'Achterberg' });
  });

  it('suggests nothing when the letters differ', () => {
    expect(
      spellingVariant('When does the Bramblecove ferry leave?', [
        'The Bramble Grove Ferry leaves at 6.40.',
      ]),
    ).toBeNull();
    expect(
      spellingVariant('Who is Professor Achterberg?', ['Professor Akterberg']),
    ).toBeNull();
  });

  it('suggests nothing when the text already spells it the same way', () => {
    expect(
      spellingVariant('When does the Bramblecove ferry leave?', [
        'The Bramblecove Ferry leaves at 6.40.',
      ]),
    ).toBeNull();
  });

  it('ignores ordinary words and short names', () => {
    expect(
      spellingVariant('when does the ferry leave', ['the fer ry leaves']),
    ).toBeNull();
    expect(
      spellingVariant('Is Bob Kay there?', ['Bobkay is there']),
    ).toBeNull();
  });
});
