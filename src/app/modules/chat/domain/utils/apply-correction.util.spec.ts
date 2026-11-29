import { ConflictException } from '@nestjs/common';
import {
  applyCorrection,
  isConfident,
  MAX_NOTE_LENGTH,
  mergeNote,
} from './apply-correction.util';
import type { CorrectionView } from './views.util';

const edit = (
  chunkId: string,
  over: Partial<CorrectionView['edits'][number]> = {},
): CorrectionView['edits'][number] => ({
  chunkId,
  documentId: 'song',
  filename: 'Paper Lantern.mp3',
  modality: 'audio',
  startMs: 0,
  endMs: 30_000,
  before: "don't wanna touch the color",
  after: "don't wanna touch the cover",
  context: '…',
  occurrences: 1,
  confident: true,
  ...over,
});
const proposal = (over: Partial<CorrectionView> = {}): CorrectionView => ({
  wrong: 'color',
  right: "don't wanna touch the cover",
  edits: [edit('c1'), edit('c2')],
  note: null,
  ...over,
});

describe('isConfident', () => {
  it('is true when every edit holds the wrong words, all in one item', () => {
    expect(isConfident(proposal())).toBe(true);
  });

  it('is false when any edit is only a look-alike line', () => {
    expect(
      isConfident(
        proposal({ edits: [edit('c1'), edit('c2', { confident: false })] }),
      ),
    ).toBe(false);
  });

  it('is false when the edits span several items', () => {
    expect(
      isConfident(
        proposal({ edits: [edit('c1'), edit('c2', { documentId: 'other' })] }),
      ),
    ).toBe(false);
  });

  it('is true for a stated fact alone, false for nothing at all', () => {
    const note = {
      documentId: 'song',
      filename: 'Paper Lantern.mp3',
      text: 'Artist: Lorde',
    };
    expect(isConfident(proposal({ edits: [], note }))).toBe(true);
    expect(isConfident(proposal({ edits: [], note: null }))).toBe(false);
  });
});

describe('mergeNote', () => {
  it('appends the fact as its own sentence', () => {
    expect(mergeNote('', 'Artist: Lorde')).toBe('Artist: Lorde.');
    expect(mergeNote('Recorded live', 'Artist: Lorde')).toBe(
      'Recorded live. Artist: Lorde.',
    );
  });

  it('skips a fact the note already states, or one that would not fit', () => {
    expect(mergeNote('Artist: Lorde.', 'artist: lorde')).toBeNull();
    expect(
      mergeNote('x'.repeat(MAX_NOTE_LENGTH - 2), 'Artist: Lorde'),
    ).toBeNull();
  });
});

describe('applyCorrection', () => {
  const deps = (failOn: string[] = []) => {
    const replaced: string[] = [];
    const notes = new Map<string, string>([['song', 'Recorded live.']]);
    const skipped: string[] = [];
    return {
      replaced,
      notes,
      skipped,
      deps: {
        replaceInChunk: (id: string) => {
          if (failOn.includes(id))
            return Promise.reject(new ConflictException('gone'));
          replaced.push(id);
          return Promise.resolve();
        },
        getNote: (id: string) => Promise.resolve(notes.get(id) ?? ''),
        setNote: (id: string, note: string) => {
          notes.set(id, note);
          return Promise.resolve();
        },
        onSkip: (what: string) => skipped.push(what),
      },
    };
  };

  it('applies every edit and returns what changed, for undo', async () => {
    const t = deps();
    const applied = await applyCorrection(proposal(), t.deps);
    expect(t.replaced).toEqual(['c1', 'c2']);
    expect(applied.edits.map((e) => [e.chunkId, e.before, e.after])).toEqual([
      ['c1', "don't wanna touch the color", "don't wanna touch the cover"],
      ['c2', "don't wanna touch the color", "don't wanna touch the cover"],
    ]);
    expect(applied.note).toBeNull();
  });

  it('keeps going when one edit fails (wording already changed)', async () => {
    const t = deps(['c1']);
    const applied = await applyCorrection(proposal(), t.deps);
    expect(applied.edits.map((e) => e.chunkId)).toEqual(['c2']);
    expect(t.skipped).toEqual(['edit in chunk c1']);
  });

  it('appends a stated fact to the note and keeps the previous note', async () => {
    const t = deps();
    const note = {
      documentId: 'song',
      filename: 'Paper Lantern.mp3',
      text: 'Artist: Lorde',
    };
    const applied = await applyCorrection(
      proposal({ edits: [], note }),
      t.deps,
    );
    expect(t.notes.get('song')).toBe('Recorded live. Artist: Lorde.');
    expect(applied.note).toEqual({
      documentId: 'song',
      previous: 'Recorded live.',
      text: 'Recorded live. Artist: Lorde.',
    });
  });
});
