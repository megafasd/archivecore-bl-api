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
