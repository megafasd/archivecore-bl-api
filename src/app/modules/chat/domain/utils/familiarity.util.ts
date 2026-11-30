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

export const ENCYCLOPEDIA_MIN = 0.8;
export const GENERAL_ONLY_MIN = 0.5;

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

/** Both probes must agree; a failed probe (NaN) never counts as yes. */
export function isGeneralKnowledge(
  encyclopedia: number,
  generalOnly: number,
): boolean {
  return encyclopedia > ENCYCLOPEDIA_MIN && generalOnly > GENERAL_ONLY_MIN;
}
