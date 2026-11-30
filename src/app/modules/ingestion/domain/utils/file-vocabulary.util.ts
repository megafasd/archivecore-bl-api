/**
 * Words Whisper should spell as the user does, from what the user has told us
 * about a file: its name ("Bramblecove ferry.mp3") and its note. Sent as
 * hotwords, which faster-whisper applies to every 30 s window. Tested on
 * speaches, 2026-11-30: "Bramble Cove" -> "Bramblecove", "Akterberg" ->
 * "Achterberg", "iron pine" -> "Ironpine" once the word was given.
 * The `prompt` field is left to WHISPER_PROMPT: prompt terms have looped in
 * hallucinations over music (README).
 *
 * Only names: an ordinary word in the list disturbs others. With "ferry"
 * added, "Odessa Marlowe" came out "Odessa Marlow" 3/3 times; with
 * "Bramblecove" added it stayed "Marlowe" 4/4. A name is a capitalized word
 * of the file name, or a capitalized word or code in the note.
 */

/** Words that say what kind of file it is, not what is in it. */
const GENERIC = new Set([
  'audio',
  'recording',
  'record',
  'voice',
  'note',
  'notes',
  'memo',
  'track',
  'video',
  'movie',
  'clip',
  'image',
  'photo',
  'picture',
  'screen',
  'screenshot',
  'scan',
  'file',
  'document',
  'final',
  'copy',
  'untitled',
  'whatsapp',
  'dscf',
  'mvimg',
  'edit',
  'export',
]);

/** Terms at most: a long list biases ordinary words and costs prompt room. */
export const FILE_VOCABULARY_MAX = 12;

export function fileVocabulary(filename: string, note = ''): string[] {
  const stem = filename.replace(/\.[^.]+$/, '');
  const fromName = stem
    .split(/[\s_\-.,()[\]]+/)
    .filter(
      (w) => /^\p{Lu}\p{L}{3,}$/u.test(w) && !GENERIC.has(w.toLowerCase()),
    );
  // From a note, only names and codes: "the speaker is Odessa Marlowe from Bramblecove".
  const fromNote = (note.match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w, i) =>
      w.length >= 3 &&
      i > 0 &&
      (/^\p{Lu}/u.test(w) || /\p{N}/u.test(w)) &&
      /\p{L}/u.test(w),
  );
  const out: string[] = [];
  const seen = new Set<string>();
  for (const w of [...fromName, ...fromNote]) {
    const k = w.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(w);
  }
  return out.slice(0, FILE_VOCABULARY_MAX);
}
