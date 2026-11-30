import type { Condensed, Route } from './focus.util';

/**
 * The retriever for a message, from the router's choice plus a safety net:
 * a message that points at material (files sent with it or named in it, a file
 * the router matched, a correction or a stated fact about an item) always gets the content
 * pipeline, whatever the router said. When in doubt, retrieve.
 */
export function resolveRoute(
  condensed: Condensed,
  context: { pointedAt: string[] },
): Route {
  if (condensed.route === 'content') return 'content';
  const pointsAtMaterial =
    context.pointedAt.length > 0 ||
    condensed.fileId !== null ||
    condensed.correction !== null ||
    condensed.fact !== null;
  return pointsAtMaterial ? 'content' : condensed.route;
}

/**
 * "Which file was the video?", "which one is a recording?", "which of these
 * are photos?": a question about the kind of item, answered from the list of
 * what was shared (it says which items were sent in this chat), never by
 * searching content. Searched, it found a library video's chunks and
 * answered from them (QA run, 2026-11-30). A question about what an item says
 * ("which video talks about the budget?") does not match.
 */
const WHICH_KIND =
  /\bwhich\b.{0,40}?\b(is|was|are|were)\s+(an?\s+|the\s+)?(videos?|recordings?|audio( files?)?|voice (notes?|memos?)|images?|pictures?|photos?|pdfs?|documents?)\b/i;

export function asksWhichKind(text: string): boolean {
  return WHICH_KIND.test(text);
}
