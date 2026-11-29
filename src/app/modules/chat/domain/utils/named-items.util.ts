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
