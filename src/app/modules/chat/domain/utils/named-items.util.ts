/**
 * Items a message names ("Summarize Velora Oct SOA.pdf", "what is tidepool
 * about?"). A question that is mostly a file's name is not similar in meaning
 * to the file's content (measured: a bank statement's chunks scored 0.33-0.41
 * against "Summarize <its name>", under the 0.45 cutoff), so a named item is
 * treated like one the user pointed at: its chunks skip the cutoff.
 */

/** Names shorter than this, without their extension, only match with it. */
export const MIN_BARE_NAME = 4;

/** Lowercase words separated by single spaces (punctuation and dots dropped). */
function words(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function withoutExtension(filename: string): string {
  return filename.replace(/\.[a-z0-9]{1,8}$/i, '');
}

/** One-word name parts that say what kind of take a file is, not which. */
const GENERIC_PARTS = new Set([
  'live',
  'remix',
  'demo',
  'final',
  'edit',
  'version',
  'acoustic',
  'remastered',
  'remaster',
  'instrumental',
  'cover',
  'official',
  'audio',
  'video',
  'lyrics',
  'copy',
  'draft',
  'mix',
  'extended',
  'radio',
]);

/**
 * The parts of a name joined by a spaced dash, which name the item on their
 * own: "Quiet Harbor - The Tidewells.mp3" is asked about as "Quiet Harbor"
 * (or "The Tidewells"), hardly ever by its whole file name. Bracketed parts
 * ("(Official Video)") are dropped. A part needs two words, or one word of
 * MIN_BARE_NAME characters that is not a generic one ("Live", "Remix").
 */
function nameParts(filename: string): string[] {
  const parts = withoutExtension(filename)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/\s+[-–—]\s+/);
  if (parts.length < 2) return [];
  return parts
    .map(words)
    .filter((p) =>
      p.includes(' ')
        ? true
        : p.length >= MIN_BARE_NAME && !GENERIC_PARTS.has(p),
    );
}

/**
 * Ids of the documents whose filename the message mentions, with or without
 * the extension, ignoring case and punctuation, on word boundaries. Longer
 * names are matched first and their words removed, so "notes v2" names only
 * `notes v2.txt`, not also `notes.txt`; "notes and notes v2" names both.
 */
export function namedItems(
  message: string,
  docs: { id: string; filename: string }[],
): string[] {
  let text = ` ${words(message)} `;
  const phrases = docs
    .flatMap((d) => {
      const full = words(d.filename);
      const bare = words(withoutExtension(d.filename));
      return [
        { id: d.id, phrase: full },
        ...(bare !== full && bare.length >= MIN_BARE_NAME
          ? [{ id: d.id, phrase: bare }]
          : []),
        ...nameParts(d.filename)
          .filter((p) => p !== bare && p !== full)
          .map((phrase) => ({ id: d.id, phrase })),
      ];
    })
    .filter((p) => p.phrase)
    .sort((a, b) => b.phrase.length - a.phrase.length);
  const found: string[] = [];
  for (const { id, phrase } of phrases) {
    const needle = ` ${phrase} `;
    if (!text.includes(needle)) continue;
    if (!found.includes(id)) found.push(id);
    // Blank the match out so a shorter name inside it does not match too.
    text = text.split(needle).join(' ');
  }
  return found;
}
