/**
 * The answer as saved: without what belongs to the prompt, not to the user.
 *
 * - The picture label of an excerpt header ("[image 1 attached]"), which the
 *   model sometimes copies: "DSCF0973.JPG ([image 1 attached])". Removed with
 *   brackets around it.
 * - Citation numbers that point at no excerpt (the model sometimes invents
 *   them). A bracketed group of only such numbers goes whole, so no "()" is
 *   left behind.
 *
 * Valid [n] markers stay: Developer mode shows them, Normal mode hides them.
 */
export function cleanAnswer(answer: string, validNumbers: Set<number>): string {
  const invalid = (n: string) => !validNumbers.has(Number(n));
  return (
    answer
      .replace(
        /\s?\(\s*\[image \d+ attached\]\s*\)|\s?\[image \d+ attached\]|\s?[—–-]?\s*\(?picture attached \(\d+\)\)?/gi,
        '',
      )
      // "([7])" or "([7][8])" with every number invalid: the whole group.
      .replace(/\s?\((\s*\[\d+\]\s*,?)+\)/g, (group) =>
        [...group.matchAll(/\[(\d+)\]/g)].every((m) => invalid(m[1]))
          ? ''
          : group,
      )
      .replace(/\s?\[(\d+)\](?!\()/g, (m, n: string) => (invalid(n) ? '' : m))
  );
}
