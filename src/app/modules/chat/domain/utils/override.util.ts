/**
 * In-context overrides: corrections a conversation reads into library chunks
 * when its prompt is built. The stored chunk (and every other conversation's
 * view of it) stays as it was.
 */

export interface Override {
  chunkId: string;
  before: string;
  after: string;
}

/**
 * The chunk text as this conversation reads it: each override's `before`
 * becomes its `after`, oldest override first. `applied` says whether anything
 * changed, so the excerpt can be marked as corrected by the user.
 *
 * Every copy of `before` in the chunk is replaced. A correction is a matched
 * phrase (often a repeated chorus line), and the result only affects this
 * conversation's prompt, never the stored text.
 */
export function applyOverrides(
  content: string,
  overrides: Pick<Override, 'before' | 'after'>[],
): { content: string; applied: boolean } {
  let out = content;
  for (const o of overrides) {
    if (o.before && out.includes(o.before))
      out = out.split(o.before).join(o.after);
  }
  return { content: out, applied: out !== content };
}

/** Lowercase words, for a loose "does the query mention it" check. */
const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Re-querying for full-text search: when the question uses a corrected
 * wording, the stored chunk still holds the misheard one, so add those words
 * to the keyword query. ("top of my mind" also searches "top of my lip".)
 * Returns the query unchanged when no override is mentioned.
 */
export function expandWithOverrides(
  query: string,
  overrides: Pick<Override, 'before' | 'after'>[],
): string {
  const q = words(query);
  const extra = [
    ...new Set(
      overrides
        .filter((o) => {
          const after = words(o.after);
          return after !== '' && q.includes(after);
        })
        .map((o) => o.before.trim()),
    ),
  ].filter((b) => b && !q.includes(words(b)));
  return extra.length ? `${query} ${extra.join(' ')}` : query;
}
