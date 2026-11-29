/**
 * Turns "the actual line is 'top of my lip'" into a concrete edit: where in a
 * chunk's text the misheard words are, and what replaces them. Pure, so it
 * can be tested on real transcripts.
 */

export interface PhraseMatch {
  /** Exact text in the chunk to replace. */
  before: string;
  /** Replacement, as the user wrote it. */
  after: string;
  /** Character offsets of `before` in the chunk text. */
  start: number;
  end: number;
  /**
   * Lower is a better fit; compares matches from different chunks. Characters
   * changed, plus a large penalty when the stretch does not contain `wrong`.
   */
  score: number;
}

/** Score penalty for a stretch that does not contain the words the user called wrong. */
const NO_WRONG_PENALTY = 1000;

interface Word {
  norm: string;
  start: number;
  end: number;
}

const WORD = /[\p{L}\p{N}']+/gu;

function words(text: string): Word[] {
  return [...text.matchAll(WORD)].map((m) => ({
    norm: m[0].toLowerCase().replace(/'/g, ''),
    start: m.index,
    end: m.index + m[0].length,
  }));
}

const normWords = (text: string) => words(text).map((w) => w.norm);

/** Removes quotes and trailing punctuation the user wrapped the phrase in. */
export function cleanPhrase(text: string): string {
  return text
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’.,!?]+$/g, '')
    .trim();
}

/** Levenshtein distance between two strings (characters or word arrays). */
function editDistance<T>(a: ArrayLike<T>, b: ArrayLike<T>): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Most characters a stretch may differ from the correction and still be "the same line". */
const MAX_CHANGED = 0.4;

/** Whether two phrases look alike: few enough characters differ. */
const alike = (a: string, b: string) =>
  editDistance(a, b) <=
  Math.max(1, Math.floor(MAX_CHANGED * Math.max(a.length, b.length)));

/**
 * Finds where `right` (the user's correction) belongs in `text`.
 *
 * - Several words: the stretch of text, up to two words shorter or longer
 *   than the correction, closest to it in characters ("Kickin' Taylor can't
 *   stand" vs "Kicking tables, can't stand": 4 of 25). It must differ, but by
 *   at most 40% of the characters. Preferred, in order: a stretch containing
 *   `wrong`, one that does not cross a sentence end, the closest, the longer. If
 *   the corrected wording is already in the text, only a separate occurrence
 *   of `wrong` is proposed.
 * - One word (or nothing aligns): the exact `wrong` phrase, ignoring case and
 *   punctuation, is replaced, if it looks like the correction (a model can
 *   name the wrong words of an earlier, unrelated line).
 *
 * Every non-overlapping best match is returned (a repeated chorus line).
 */
export function locatePhrase(
  text: string,
  wrong: string,
  right: string,
): PhraseMatch[] {
  const after = cleanPhrase(right);
  const R = normWords(after);
  const W = normWords(cleanPhrase(wrong));
  const T = words(text);
  if (R.length === 0 || T.length === 0) return [];

  const span = (i: number, n: number, score: number): PhraseMatch => ({
    before: text.slice(T[i].start, T[i + n - 1].end),
    after,
    start: T[i].start,
    end: T[i + n - 1].end,
    score,
  });
  const containsWrong = (i: number, n: number) =>
    W.length > 0 &&
    W.length <= n &&
    Array.from({ length: n - W.length + 1 }, (_, k) => k).some((k) =>
      W.every((w, j) => T[i + k + j].norm === w),
    );
  const crossesSentence = (i: number, n: number) =>
    Array.from({ length: n - 1 }, (_, k) => i + k).some((k) =>
      /[.!?]/.test(text.slice(T[k].end, T[k + 1].start)),
    );

  // The corrected wording is already there (e.g. fixed before): only a separate,
  // still-wrong occurrence of `wrong` may be proposed.
  const occursAt = (P: string[], i: number) =>
    P.every((p, j) => T[i + j]?.norm === p);
  const alreadyRight = T.some((_, i) => occursAt(R, i));
  const wrongIsInRight =
    W.length > 0 && R.some((_, i) => W.every((w, j) => R[i + j] === w));
  if (alreadyRight && (W.length === 0 || wrongIsInRight)) return [];

  if (R.length >= 2) {
    const rText = R.join(' ');
    const maxDistance = Math.max(1, Math.floor(MAX_CHANGED * rText.length));
    type Candidate = { i: number; n: number; key: number[] };
    const candidates: Candidate[] = [];
    for (let n = Math.max(1, R.length - 2); n <= R.length + 2; n++) {
      for (let i = 0; i + n <= T.length; i++) {
        if (alreadyRight && !containsWrong(i, n)) continue;
        const window = T.slice(i, i + n)
          .map((w) => w.norm)
          .join(' ');
        const distance = editDistance(window, rText);
        if (distance === 0 || distance > maxDistance) continue;
        candidates.push({
          i,
          n,
          // Lower is better, compared left to right.
          key: [
            containsWrong(i, n) ? 0 : 1,
            crossesSentence(i, n) ? 1 : 0, // a line rarely runs into the next sentence
            distance,
            -n, // on a tie, the longer stretch: its extra word is being replaced, not left over
          ],
        });
      }
    }
    if (candidates.length) {
      const cmp = (a: number[], b: number[]) => {
        for (let k = 0; k < a.length; k++)
          if (a[k] !== b[k]) return a[k] - b[k];
        return 0;
      };
      const bestKey = candidates.reduce(
        (b, c) => (cmp(c.key, b) < 0 ? c.key : b),
        candidates[0].key,
      );
      const best = candidates
        .filter((c) => cmp(c.key, bestKey) === 0)
        .sort((a, b) => a.i - b.i);
      const matches: PhraseMatch[] = [];
      let lastEnd = -1;
      for (const c of best) {
        if (c.i <= lastEnd) continue; // non-overlapping
        matches.push(span(c.i, c.n, c.key[0] * NO_WRONG_PENALTY + c.key[2]));
        lastEnd = c.i + c.n - 1;
      }
      return matches;
    }
  }

  // Exact wrong phrase -> right.
  // A one-word swap is taken as given; a longer phrase must look like the
  // correction (a model can name the wrong words of an unrelated line).
  if (W.length === 0) return [];
  if (!(W.length === 1 && R.length === 1) && !alike(W.join(' '), R.join(' ')))
    return [];
  const matches: PhraseMatch[] = [];
  for (let i = 0; i + W.length <= T.length; i++) {
    if (W.every((w, j) => T[i + j].norm === w)) {
      if (R.join(' ') === W.join(' ')) continue; // nothing would change
      matches.push(span(i, W.length, editDistance(W.join(' '), R.join(' '))));
      i += W.length - 1;
    }
  }
  return matches;
}

/**
 * Whether a match contains the words the user called wrong (or replaced the
 * exact wrong phrase), rather than only looking like the corrected wording.
 */
export function isStrongMatch(m: Pick<PhraseMatch, 'score'>): boolean {
  return m.score < NO_WRONG_PENALTY;
}

/** Up to `pad` characters around a match, for the confirm card. */
export function contextAround(text: string, m: PhraseMatch, pad = 60): string {
  const from = Math.max(0, m.start - pad);
  const to = Math.min(text.length, m.end + pad);
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}

/** Of matches found across several chunks, the best-fitting ones (ties kept: a chorus repeats). */
export function bestMatches<T extends { score: number }>(matches: T[]): T[] {
  const best = Math.min(...matches.map((m) => m.score));
  return matches.filter((m) => m.score === best);
}
