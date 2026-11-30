/**
 * "Which of them mentions a captain?" over several files: a small model reads
 * the excerpts of all of them and stops at the first match (the 4B model
 * named the ferry's captain and said the video "does not mention a captain"
 * although its excerpt said "led by Captain Imogen Reyes"). Each file is
 * asked on its own first, a short structured call, and the answer is written
 * from those findings: the per-document pattern of SPD-RAG
 * (arXiv 2603.08329).
 */

export const FILE_CHECK_SYSTEM =
  'You check one file for the user. Read only the file text given. ' +
  'Say whether it answers the question, and if it does, copy the exact words from the file that answer it.';

export const FILE_CHECK_SCHEMA = {
  type: 'object',
  properties: {
    answers: { type: 'boolean' },
    quote: { type: 'string' },
  },
  required: ['answers', 'quote'],
};

/** File text per check, at most (characters): a check is a short call. */
export const FILE_CHECK_MAX_CHARS = 3000;

export function fileCheckPrompt(
  question: string,
  filename: string,
  text: string,
): string {
  return `File: ${filename}\n<file>\n${text.slice(0, FILE_CHECK_MAX_CHARS)}\n</file>\n\nQuestion: ${question}`;
}

export interface FileFinding {
  filename: string;
  answers: boolean;
  quote: string;
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The check's reply, kept only if its quote comes from the file: at least
 * 70% of the quote's words appear in the file text. A "yes" with an invented
 * quote counts as no; a reply that cannot be read counts as no.
 */
export function parseFileCheck(
  reply: string,
  filename: string,
  text: string,
): FileFinding {
  try {
    const r = JSON.parse(reply) as { answers?: unknown; quote?: unknown };
    const quote = typeof r.quote === 'string' ? r.quote.trim() : '';
    const inFile = new Set(words(text));
    const q = words(quote);
    const grounded =
      q.length > 0 && q.filter((w) => inFile.has(w)).length / q.length >= 0.7;
    const yes = r.answers === true && grounded;
    return { filename, answers: yes, quote: yes ? quote.slice(0, 200) : '' };
  } catch {
    return { filename, answers: false, quote: '' };
  }
}

/** The findings, as a line for the answer model. */
export function findingsInstruction(findings: FileFinding[]): string {
  const lines = findings.map((f) =>
    f.answers ? `- ${f.filename}: yes ("${f.quote}")` : `- ${f.filename}: no`,
  );
  return (
    `Each of the files the user sent was checked for this question:\n${lines.join('\n')}\n` +
    'Answer from these findings: name every file marked yes, with what it says.'
  );
}
