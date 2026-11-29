/** Thrown when the text no longer matches what the caller saw. */
export class StaleTextError extends Error {}

export interface ReplaceResult {
  content: string;
  /** Where each replacement now starts, for an exact undo. */
  starts: number[];
}

/**
 * Replaces `before` with `after` at exactly the given offsets, or, with no
 * offsets, at its only occurrence. Throws StaleTextError when an offset no
 * longer holds `before`, when `before` is gone, or when it appears more than
 * once and no offsets say which (replacing every copy could change unrelated
 * words that happen to match).
 */
export function replaceAt(
  content: string,
  before: string,
  after: string,
  starts: number[] = [],
): ReplaceResult {
  if (!before) throw new StaleTextError('nothing to replace');
  let at = [...new Set(starts)].sort((a, b) => a - b);
  if (at.length === 0) {
    const first = content.indexOf(before);
    if (first < 0)
      throw new StaleTextError('This text is no longer in the chunk.');
    if (content.indexOf(before, first + 1) >= 0)
      throw new StaleTextError(
        'This text appears more than once in the chunk; say which occurrence to change.',
      );
    at = [first];
  }
  for (let i = 0; i < at.length; i++) {
    const s = at[i];
    if (content.slice(s, s + before.length) !== before)
      throw new StaleTextError(
        'This text is no longer where it was; it may have been corrected already.',
      );
    if (i > 0 && s < at[i - 1] + before.length)
      throw new StaleTextError('The occurrences to change overlap.');
  }

  let out = '';
  let from = 0;
  const newStarts: number[] = [];
  for (const s of at) {
    out += content.slice(from, s);
    newStarts.push(out.length);
    out += after;
    from = s + before.length;
  }
  out += content.slice(from);
  return { content: out, starts: newStarts };
}
