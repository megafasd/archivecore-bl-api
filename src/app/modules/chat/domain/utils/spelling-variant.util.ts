import { distinctiveTerms } from './relevance.util';

/**
 * A name the user types that a recording holds split differently:
 * "Bramblecove" against Whisper's "Bramble Cove", "Ironpine" against "Iron
 * Pine". Spoken, the two sound the same, so nothing in the audio says which is
 * right; the user's typing does. The chat then offers the usual correction as
 * a question ("Should I remember …?"), never applying it on its own.
 *
 * Only spacing, hyphens and case may differ: the letters must be the same, in
 * the same order, so "Bramblecove" never matches "Bramble Grove".
 */

const compact = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Shortest typed name considered: short words match by accident. */
export const SPELLING_VARIANT_MIN_LETTERS = 6;

export function spellingVariant(
  typed: string,
  texts: string[],
): { wrong: string; right: string } | null {
  const names = distinctiveTerms(typed).filter(
    (t) =>
      /^\p{L}[\p{L}\p{N}]*$/u.test(t) &&
      compact(t).length >= SPELLING_VARIANT_MIN_LETTERS,
  );
  for (const name of names) {
    const target = compact(name);
    for (const text of texts) {
      const words = text.match(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu) ?? [];
      for (let i = 0; i < words.length; i++) {
        let joined = '';
        for (let n = 1; n <= 3 && i + n <= words.length; n++) {
          joined += compact(words[i + n - 1]);
          if (joined.length > target.length) break;
          if (joined !== target) continue;
          const span = words.slice(i, i + n);
          // The same word, spelled the same way: nothing to suggest.
          if (n === 1 && !span[0].includes('-')) break;
          // The span as it stands in the text, spaces and all.
          const re = new RegExp(
            span
              .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
              .join('[\\s,]+'),
          );
          const wrong = text.match(re)?.[0];
          if (wrong && wrong !== name) return { wrong, right: name };
        }
      }
    }
  }
  return null;
}
