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

/**
 * A question about this chat itself: what was asked or said in it ("what was
 * the first thing I asked you?", "what did you say about the rent?", "recap
 * our conversation"). Answered from the chat, never by a search. The caller
 * also checks that the message does not point at a file ("what did we
 * discuss in the standup recording?" is about the file).
 */
const ABOUT_CHAT = [
  /\b(what|which)\b.{0,30}\b(did|have)\s+(i|you|we)\s+(just\s+)?(ask|asked|say|said|tell|told|write|wrote|mention|mentioned|talk|talked|discuss|discussed)\b/i,
  /\b(first|last|previous|earlier)\s+(thing|question|message)s?\b.{0,30}\b(i|you)\b/i,
  /\b(summari[sz]e|recap)\b.{0,25}\b(this|our|the)\s+(chat|conversation)\b/i,
];

export function asksAboutChat(text: string): boolean {
  return ABOUT_CHAT.some((re) => re.test(text));
}

/**
 * A question across the files sent in this chat ("which of them mentions a
 * captain?", "do any of these say when it opens?"). Each of the chat's files
 * is searched, not the shared library: asked over four attachments, the
 * search found a library video's "Captain Drizzle" and missed the attached
 * video's captain (QA run, 2026-11-30).
 */
const ACROSS_FILES =
  /\b(which|any|each|all|both|either|none|neither)\s+of\s+(them|these|those|the\s+(files|attachments|ones|recordings|videos|images|photos|pictures|documents))\b/i;

export function asksAcrossFiles(text: string): boolean {
  return ACROSS_FILES.test(text);
}

/** Files of this chat searched one by one for such a question, at most. */
export const ACROSS_FILES_MAX = 6;

/** Small models stop at the first match; ask for every one. */
export const ACROSS_FILES_INSTRUCTION =
  'Check each of the files the user sent and name every one that answers the question, not just the first.';
