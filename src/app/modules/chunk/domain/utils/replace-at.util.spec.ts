import { replaceAt, StaleTextError } from './replace-at.util';

describe('replaceAt', () => {
  const chorus = 'top of my lip, la la. top of my lip again. lip balm';

  it('replaces only the given occurrences and reports where they now start', () => {
    const r = replaceAt(chorus, 'top of my lip', 'top of my mind', [0, 22]);
    expect(r.content).toBe(
      'top of my mind, la la. top of my mind again. lip balm',
    );
    expect(r.starts).toEqual([0, 23]);
    // The reported starts undo it exactly.
    expect(
      replaceAt(r.content, 'top of my mind', 'top of my lip', r.starts).content,
    ).toBe(chorus);
  });

  it('leaves other copies of a short word alone', () => {
    const r = replaceAt(chorus, 'lip', 'mind', [10]);
    expect(r.content).toBe(
      'top of my mind, la la. top of my lip again. lip balm',
    );
  });

  it('without offsets, replaces a unique occurrence', () => {
    expect(replaceAt('a quick fox', 'quick', 'slow').content).toBe(
      'a slow fox',
    );
  });

  it('without offsets, refuses an ambiguous or missing phrase', () => {
    expect(() => replaceAt(chorus, 'lip', 'mind')).toThrow(StaleTextError);
    expect(() => replaceAt(chorus, 'nose', 'mind')).toThrow(/no longer/);
  });

  it('refuses an offset that no longer holds the text', () => {
    expect(() => replaceAt(chorus, 'top of my lip', 'x', [1])).toThrow(
      /no longer where it was/,
    );
  });

  it('refuses overlapping offsets', () => {
    expect(() => replaceAt('aaaa', 'aa', 'b', [0, 1])).toThrow(/overlap/);
  });
});
