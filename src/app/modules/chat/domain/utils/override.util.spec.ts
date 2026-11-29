import { applyOverrides, expandWithOverrides } from './override.util';

describe('applyOverrides', () => {
  it('reads each correction into the text and says it did', () => {
    expect(
      applyOverrides('Up on the top of my lip. Top of my lip!', [
        { before: 'top of my lip', after: 'top of my mind' },
      ]),
    ).toEqual({
      content: 'Up on the top of my mind. Top of my lip!',
      applied: true,
    });
  });

  it('applies overrides in order, so a later one can build on an earlier one', () => {
    expect(
      applyOverrides('kicking tables', [
        { before: 'kicking', after: "Kickin'" },
        { before: 'tables', after: 'Taylor' },
      ]).content,
    ).toBe("Kickin' Taylor");
  });

  it('leaves text without the wording unchanged', () => {
    expect(
      applyOverrides('nothing here', [{ before: 'lip', after: 'mind' }]),
    ).toEqual({ content: 'nothing here', applied: false });
    expect(applyOverrides('x', []).applied).toBe(false);
  });
});

describe('expandWithOverrides', () => {
  const ov = [{ before: 'top of my lip', after: 'top of my mind' }];

  it('adds the stored (misheard) words when the question uses the correction', () => {
    expect(expandWithOverrides('Why is it on the Top of my mind?', ov)).toBe(
      'Why is it on the Top of my mind? top of my lip',
    );
  });

  it('leaves other questions alone', () => {
    expect(expandWithOverrides('who sings it?', ov)).toBe('who sings it?');
  });

  it('does not repeat words the question already has', () => {
    expect(expandWithOverrides('top of my mind or top of my lip?', ov)).toBe(
      'top of my mind or top of my lip?',
    );
  });
});
