/**
 * A question that no file answers but whose words a file mentions ("what is a
 * quokka?" in a chat with "Quokka Kitchen") was declined: the mention note
 * says the name may be private. Two one-token yes/no probes read the model's
 * own confidence (logprobs) that the question is general knowledge; only when
 * both agree is the mention dropped, so it is answered from general knowledge.
 * This follows TARG (arXiv 2511.09803), which gates retrieval on the margin
 * between the model's top tokens.
 *
 * Measured with harness/familiarity.mjs (qwen3.5:4b, 2026-11-30), 7 general
 * and 8 private questions:
 * - the "encyclopedia" probe alone said yes to private ones (Glimmerfax 0.76);
 * - the "general knowledge alone" probe kept every private one at 0.34 or less;
 * - both together: 5 of 7 general answered, 0 of 8 private.
 * A single word ("Pelican") was not asked about: as a word it is
 * encyclopedic, as "the Pelican project" it is private.
 */
export const ENCYCLOPEDIA_PROBE = (question: string) =>
  `Is this a general-knowledge question that any encyclopedia could answer, rather than a question about the asker's own projects, documents, people or places? Question: "${question}" Answer yes or no.`;

export const GENERAL_ONLY_PROBE = (question: string) =>
  `Can this question be answered correctly from general knowledge alone, without the asker's private files or notes? Question: "${question}" Answer yes or no.`;

/**
 * The same question with the file's own text in view: is it about the file
 * (A) or general knowledge that does not depend on it (B)? It separates
 * "what do real lanternfish eat?" (0.93) from "who is the captain of the
 * Lanternfish project?" (0.16), but alone it called "the Glimmerfax dental
 * insurance provider" general (0.81: the handbook says nothing about dental).
 * So it counts only together with GENERAL_ONLY_PROBE above a lower bar
 * (Glimmerfax 0.34 there). harness/disambiguate.mjs, 18 cases, 2026-11-30.
 */
export const FILE_AWARE_PROBE = (fileText: string, question: string) =>
  `A file the user shared says:\n"${fileText}"\n\nThe user asks: "${question}"\n\nIs the user asking about this file or what it describes (answer A), or asking a general-knowledge question that does not depend on this file (answer B)? Answer A or B.`;

/** File text shown to the file-aware probe, at most (characters). */
export const FILE_AWARE_MAX_CHARS = 400;

export const ENCYCLOPEDIA_MIN = 0.8;
export const GENERAL_ONLY_MIN = 0.5;
export const FILE_AWARE_MIN = 0.85;
export const GENERAL_ONLY_WITH_FILE_MIN = 0.4;

/** P(yes) among the yes/no candidates of the first token; NaN when neither appears. */
export function yesShare(top: { token: string; logprob: number }[]): number {
  let yes = 0;
  let no = 0;
  for (const t of top) {
    const p = Math.exp(t.logprob);
    if (/^\s*yes/i.test(t.token)) yes += p;
    else if (/^\s*no/i.test(t.token)) no += p;
  }
  return yes + no > 0 ? yes / (yes + no) : NaN;
}

/** P(B) among the A/B candidates of the first token; NaN when neither appears. */
export function bShare(top: { token: string; logprob: number }[]): number {
  let a = 0;
  let b = 0;
  for (const t of top) {
    const p = Math.exp(t.logprob);
    if (/^\s*\(?A\b/.test(t.token)) a += p;
    else if (/^\s*\(?B\b/.test(t.token)) b += p;
  }
  return a + b > 0 ? b / (a + b) : NaN;
}

/**
 * General knowledge when the two question probes agree, or when the
 * file-aware probe is sure and the general-only probe leans yes. A failed
 * probe (NaN) never counts as yes.
 */
export function isGeneralKnowledge(
  encyclopedia: number,
  generalOnly: number,
  fileAware = NaN,
): boolean {
  return (
    (encyclopedia > ENCYCLOPEDIA_MIN && generalOnly > GENERAL_ONLY_MIN) ||
    (fileAware > FILE_AWARE_MIN && generalOnly > GENERAL_ONLY_WITH_FILE_MIN)
  );
}
