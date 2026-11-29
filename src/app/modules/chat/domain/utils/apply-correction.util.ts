import type { CorrectionView } from './views.util';

/** Longest note a document may have (the frontend and the DTO use the same limit). */
export const MAX_NOTE_LENGTH = 500;

/** What was changed when a correction was applied without asking, so it can be undone. */
export interface AppliedCorrection {
  edits: {
    chunkId: string;
    documentId: string;
    before: string;
    after: string;
  }[];
  /** The note as it was before (for undo) and as it is now. */
  note: { documentId: string; previous: string; text: string } | null;
}

/**
 * Whether a correction is safe to apply without asking: every edit contains
 * the exact words the user called wrong, and all edits are in one item (a
 * correction matching lines in several items is ambiguous). A stated fact on
 * its own is always safe: it is grounded in the user's message and targets
 * one item.
 */
export function isConfident(p: CorrectionView): boolean {
  if (p.edits.length === 0) return p.note !== null;
  return (
    p.edits.every((e) => e.confident) &&
    new Set(p.edits.map((e) => e.documentId)).size === 1
  );
}

/**
 * The note with a fact appended as its own sentence, or null when the note
 * already says it or would grow past the limit. Mirrors the frontend's
 * `appendToNote`.
 */
export function mergeNote(current: string, addition: string): string | null {
  const now = current.trim();
  const add = addition.trim();
  if (!add || now.toLowerCase().includes(add.toLowerCase())) return null;
  const sentence = /[.!?]$/.test(add) ? add : `${add}.`;
  const merged = now
    ? `${/[.!?]$/.test(now) ? now : `${now}.`} ${sentence}`
    : sentence;
  return merged.length > MAX_NOTE_LENGTH ? null : merged;
}

export interface ApplyDeps {
  replaceInChunk(id: string, before: string, after: string): Promise<unknown>;
  getNote(documentId: string): Promise<string>;
  setNote(documentId: string, note: string): Promise<unknown>;
  /** Told about each step that could not be applied (already changed, gone, ...). */
  onSkip?(what: string, error: Error): void;
}

/**
 * Applies a correction: each edit (every occurrence in its chunk, re-embedded
 * by the chunk service) and the note. One failing step (a 409 when the wording
 * is already gone, a deleted item) does not stop the others; only what was
 * really changed is returned.
 */
export async function applyCorrection(
  p: CorrectionView,
  deps: ApplyDeps,
): Promise<AppliedCorrection> {
  const applied: AppliedCorrection = { edits: [], note: null };
  for (const e of p.edits) {
    try {
      await deps.replaceInChunk(e.chunkId, e.before, e.after);
      applied.edits.push({
        chunkId: e.chunkId,
        documentId: e.documentId,
        before: e.before,
        after: e.after,
      });
    } catch (err) {
      deps.onSkip?.(`edit in chunk ${e.chunkId}`, err as Error);
    }
  }
  if (p.note) {
    try {
      const previous = await deps.getNote(p.note.documentId);
      const text = mergeNote(previous, p.note.text);
      if (text !== null) {
        await deps.setNote(p.note.documentId, text);
        applied.note = { documentId: p.note.documentId, previous, text };
      }
    } catch (err) {
      deps.onSkip?.(`note on ${p.note.documentId}`, err as Error);
    }
  }
  return applied;
}
