import type { ChatMessage } from 'src/app/modules/ai/domain/services/ollama.service';
import type { Mention } from './relevance.util';

export interface ContextHit {
  chunkId: string;
  documentId: string;
  filename: string;
  modality: string;
  content: string;
  startMs: number;
  endMs: number;
  similarity: number;
  /** Stored keyframe of a video chunk (or an image item), relative to the storage root. */
  framePath?: string;
  /**
   * The excerpt has a picture the vision model could see. buildPrompt decides
   * which used excerpts get one (best first, up to maxImages); the caller then
   * loads exactly those (withPictures) and attaches them (attachImages).
   */
  hasFrame?: boolean;
  /** 1-based PDF page; 0 or absent when not paged. */
  page?: number;
  /** What the user said about this file (artist, speaker, a correction). */
  note?: string;
  /** The user corrected this chunk's text. */
  edited?: boolean;
  /** From a file the user sent or pointed at; it skipped the similarity cutoff. */
  focus?: boolean;
}

/** One item the user has shared, for the inventory route. */
export interface InventoryItem {
  filename: string;
  modality: string;
  durationMs: number;
  /** library | conversation */
  scope: string;
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface PromptInput {
  system: string;
  history: HistoryTurn[];
  /** Ranked best first; already filtered by the similarity threshold. */
  hits: ContextHit[];
  question: string;
  /** Tokens available for the prompt: the context window minus room for the answer. */
  budgetTokens: number;
  /** Share of the budget held for conversation history before context is added. */
  historyShare?: number;
  /** Estimated cost of one image in the vision model's context. */
  tokensPerImage?: number;
  /** Pictures sent with one prompt, at most. */
  maxImages?: number;
  /** Lines placed just before the question, e.g. the user's correction. */
  instructions?: string[];
  /**
   * Inventory route only: what the user has shared, from a structured lookup.
   * It replaces excerpts for questions about what is available.
   */
  inventory?: InventoryItem[];
  /**
   * Files that mention the question's names or codes although none of their
   * chunks passed the relevance gate; used only when no excerpt goes in.
   */
  mentions?: Mention[];
  /**
   * The question is about this chat itself ("what was the first thing I
   * asked?"): the user's earlier messages, in order. Replaces the "nothing
   * shared is relevant" note, which the model echoed as "I couldn't find it
   * in your files".
   */
  chatQuestions?: string[];
  count: (text: string) => number;
}

export interface NumberedHit extends ContextHit {
  /** Citation number shown to the model and the user, 1-based. */
  n: number;
  /** Whether this excerpt carries its file's note (only the first one per file does). */
  showNote: boolean;
  /** 1-based position of this excerpt's picture among the attached images; absent when none. */
  imageIndex?: number;
}

export interface BuiltPrompt {
  messages: ChatMessage[];
  used: NumberedHit[];
  /** Relevant hits that did not fit in the budget. */
  dropped: ContextHit[];
  historyTurns: number;
  estimatedTokens: number;
}

/** Chat templates add a few tokens of framing per message. */
const PER_MESSAGE_OVERHEAD = 4;

export function formatMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return hh > 0 ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

/**
 * The excerpt's header line, plus what the user told us about it:
 * "(wording corrected by the user)" on an edited chunk, "[image k attached]"
 * when the k-th attached picture belongs to it, and the file's note on a
 * second line when `showNote` is set.
 */
function hitHeader(
  hit: ContextHit,
  n: number,
  showNote = false,
  imageIndex?: number,
): string {
  const when =
    hit.startMs >= 0
      ? ` @ ${formatMs(hit.startMs)}–${formatMs(hit.endMs)}`
      : '';
  const page = hit.page && hit.page > 0 ? `, p. ${hit.page}` : '';
  const corrected = hit.edited ? ' (wording corrected by the user)' : '';
  // Not a bracketed tag: the model copied "[image 1 attached]" into answers.
  const picture = imageIndex ? ` — picture attached (${imageIndex})` : '';
  const header = `[${n}] ${hit.filename} (${hit.modality}${when}${page})${picture}${corrected}`;
  const note = showNote && hit.note?.trim() ? hit.note.trim() : '';
  return note
    ? `${header}\nNote from the user about this item: ${note}`
    : header;
}

function contextBlock(hits: NumberedHit[]): string {
  return hits
    .map(
      (h) =>
        `${hitHeader(h, h.n, h.showNote, h.imageIndex)}\n${h.content.replace('Transcript: low confidence', 'Accuracy: low confidence')}`,
    )
    .join('\n\n');
}

/** Earlier messages listed in a question about the chat, at most (the first and the latest). */
export const CHAT_QUESTIONS_FIRST = 10;
export const CHAT_QUESTIONS_LAST = 20;

/**
 * A question about the chat itself. The earlier messages are listed in order
 * so a small model need not count turns: asked "what was the first thing I
 * asked?", qwen3.5:4b named the second question 2/10 times without the list,
 * 0/10 with it (harness/history.mjs, 2026-11-30).
 */
export function conversationNote(questions: string[]): string {
  const short = (q: string) => q.replace(/\s+/g, ' ').trim().slice(0, 200);
  const numbered = questions.map((q, i) => `${i + 1}. ${short(q)}`);
  const listed =
    numbered.length > CHAT_QUESTIONS_FIRST + CHAT_QUESTIONS_LAST
      ? [
          ...numbered.slice(0, CHAT_QUESTIONS_FIRST),
          '…',
          ...numbered.slice(-CHAT_QUESTIONS_LAST),
        ]
      : numbered;
  const list = listed.length
    ? ` The user's earlier messages in this chat, in order:\n${listed.join('\n')}`
    : ' This is the first message of the chat.';
  return `(This question is about this chat itself: answer from the messages above, without citation numbers.${list})`;
}

/** Small models copy the [n] habit even with no excerpts; say so explicitly. */
export const NO_CONTEXT_NOTE =
  '(Nothing the user has shared is relevant to this question. Answer without citation numbers.)';

/**
 * No excerpts, but the user's files mention the question's names or codes
 * (mentionedFiles). Saying "nothing is relevant" there made a small model
 * call a company in the user's own handbook fictional.
 *
 * The wording was chosen against qwen3.5:4b, 5 runs per case: two questions
 * about a private name the files mention but do not answer (should say the
 * files do not cover it) and two general ones a file happens to mention
 * ("March", "NASA": should still be answered). "If general knowledge answers
 * it, answer from that" let the model invent a backstory for the private name
 * (0/5); limiting general knowledge to widely known facts, and saying the
 * name may be private, gave 20/20.
 *
 * "Say the files do not cover it" then went wrong the other way: asked why it
 * would not use the lyrics of a song in the library (a follow-up whose
 * passages were all rejected), the model said the file had no lyrics. The
 * note now speaks of the passages this search returned, never of the file's
 * contents, and suggests asking about the file directly: 24/25 on the four
 * cases above plus that follow-up (5/5 without denying the lyrics, against
 * 4/5 before).
 *
 * Its "Search found…, none of the passages" came back in answers as "the
 * search results" and "the passages found". Said in the user's terms (and
 * with the prompt speaking of "the user's files", not excerpts), answers in
 * the same harness were free of such words 43/45 times against 27/45, with
 * the same behaviour (43/45; one NASA question declined, one lyrics
 * follow-up still unsure).
 */
export function mentionNote(mentions: Mention[]): string {
  const found = mentions
    .map((m) => `${m.filename} mentions ${m.terms.join(', ')}`)
    .join(', and ');
  const names = mentions.map((m) => m.filename).join(', ');
  const which = mentions.length === 1 ? names : 'these files';
  const does = mentions.length === 1 ? 'does or does not' : 'do or do not';
  const subjects = [...new Set(mentions.flatMap((m) => m.terms))].join(', ');
  return (
    `(Of the user’s files, ${found}, but none of what was found for this question answers it. ` +
    `Do not claim what ${which} ${does} contain. ` +
    `Use general knowledge only for widely known facts; ${subjects} may be private to the user, ` +
    `so if the question is about ${subjects} itself, say you couldn’t find the answer ` +
    `and suggest asking about ${names} directly. Answer without citation numbers.)`
  );
}

/** Inventory lines listed in full; above this, the newest are listed and all are counted. */
export const INVENTORY_LIST_MAX = 150;

export const INVENTORY_HEADING =
  'Items the user has shared (complete list; never cite it):';

export const NO_INVENTORY_LINE = 'The user has not shared any items yet.';

/** Answering from the list: no excerpts, so no citation numbers either. */
export const INVENTORY_NOTE =
  '(Answer from this list, without citation numbers.)';

/** The inventory route's context: one line per item, newest first, with exact totals. */
export function inventoryBlock(items: InventoryItem[]): string {
  if (items.length === 0) return NO_INVENTORY_LINE;
  const lines = items.slice(0, INVENTORY_LIST_MAX).map((i) => {
    const parts = [i.modality];
    if (i.durationMs > 0) parts.push(formatMs(i.durationMs));
    if (i.scope === 'conversation') parts.push('sent in this chat');
    return `- ${i.filename} (${parts.join(', ')})`;
  });
  // Exact totals on every list: small models miscount ("3 recordings" for 2 audio + 1 text).
  const counts = new Map<string, number>();
  for (const i of items) {
    counts.set(i.modality, (counts.get(i.modality) ?? 0) + 1);
  }
  const totals = [...counts].map(([m, n]) => `${n} ${m}`).join(', ');
  if (items.length > INVENTORY_LIST_MAX) {
    lines.push(`- …and ${items.length - INVENTORY_LIST_MAX} older items.`);
  }
  lines.push(
    `Totals: ${items.length} item${items.length === 1 ? '' : 's'} (${totals}).`,
  );
  return `${INVENTORY_HEADING}\n${lines.join('\n')}`;
}

function userMessage(
  question: string,
  hits: NumberedHit[],
  instructions: string[] = [],
  inventory?: InventoryItem[],
  mentions: Mention[] = [],
  chatQuestions?: string[],
): string {
  const lead = instructions.map((l) => `${l}\n`).join('');
  if (inventory) {
    return `${lead}${question}\n\n${inventoryBlock(inventory)}\n\n${INVENTORY_NOTE}`;
  }
  if (hits.length === 0) {
    const note = chatQuestions
      ? conversationNote(chatQuestions)
      : mentions.length
        ? mentionNote(mentions)
        : NO_CONTEXT_NOTE;
    return `${lead}${question}\n\n${note}`;
  }
  // Fenced, so the model can tell the user's material (which may contain text
  // that reads like instructions) from the question itself.
  return (
    `From the user’s files. Cite each fact with its number, like [1]; never mention this list, its numbers or labels.\n\n` +
    `<files>\n${contextBlock(hits)}\n</files>\n\n${focusLine(hits)}${lead}Question: ${question}`
  );
}

/**
 * Names the file(s) the user is asking about, so a small model reads "this
 * file" correctly and does not mix in other files' excerpts.
 */
function focusLine(hits: NumberedHit[]): string {
  const names = [
    ...new Set(hits.filter((h) => h.focus).map((h) => h.filename)),
  ];
  if (names.length === 0) return '';
  const which =
    names.length === 1
      ? `${names[0]}, which the user sent. Answer from it`
      : `${names.join(' and ')}, which the user sent. Answer from them`;
  return `The question is about ${which}; use the rest only if it clearly helps.\n`;
}

/**
 * Assembles the final chat messages within a token budget.
 *
 * Order of priority: system prompt and question (always), then a reserved
 * slice for recent history, then as many context chunks as fit (best first),
 * then any history that fits in what is left. Pictures go only to excerpts
 * that are used (best first, up to maxImages), at a flat estimated cost; an
 * excerpt that fits only without its picture goes in without it.
 */
export function buildPrompt(input: PromptInput): BuiltPrompt {
  const { count, budgetTokens } = input;
  const tokensPerImage = input.tokensPerImage ?? 0;
  const maxImages = input.maxImages ?? Infinity;
  const msgCost = (text: string) => count(text) + PER_MESSAGE_OVERHEAD;

  // Sized as if no excerpt fits, which is when the mention note is used.
  const fixed =
    msgCost(input.system) +
    msgCost(
      userMessage(
        input.question,
        [],
        input.instructions,
        input.inventory,
        input.mentions,
      ),
    );
  let remaining = budgetTokens - fixed;
  const historyReserve = Math.max(
    0,
    Math.floor(remaining * (input.historyShare ?? 0.25)),
  );
  remaining -= historyReserve;

  // Context chunks, best first, while they fit.
  const used: NumberedHit[] = [];
  const dropped: ContextHit[] = [];
  const contextIntro =
    count(userMessage('', [{ ...emptyHit, n: 1, showNote: false }])) -
    count(hitHeader(emptyHit, 1));
  const notedFiles = new Set<string>();
  let pictures = 0;
  // When the user points at items, only their pictures go to the model: a
  // generic "what is in this picture?" also matched keyframes of an unrelated
  // video (reranker ~0.9), and the model described "your photos".
  const focusPicturesOnly = input.hits.some((h) => h.focus);
  for (const hit of input.hits) {
    const n = used.length + 1;
    const showNote = !!hit.note?.trim() && !notedFiles.has(hit.documentId);
    const textCost = (imageIndex?: number) =>
      count(`${hitHeader(hit, n, showNote, imageIndex)}\n${hit.content}\n\n`) +
      (used.length === 0 ? contextIntro : 0);
    const imageIndex =
      hit.hasFrame && pictures < maxImages && (!focusPicturesOnly || hit.focus)
        ? pictures + 1
        : undefined;
    const withPicture = imageIndex
      ? textCost(imageIndex) + tokensPerImage
      : Infinity;
    const withoutPicture = textCost();
    if (withPicture <= remaining) {
      used.push({ ...hit, n, showNote, imageIndex });
      pictures++;
      remaining -= withPicture;
    } else if (withoutPicture <= remaining) {
      used.push({ ...hit, n, showNote });
      remaining -= withoutPicture;
    } else {
      dropped.push(hit);
      continue;
    }
    if (showNote) notedFiles.add(hit.documentId);
  }

  // History, newest first, in the reserved slice plus whatever context left over.
  remaining += historyReserve;
  const history: HistoryTurn[] = [];
  for (let i = input.history.length - 1; i >= 0; i--) {
    const cost = msgCost(input.history[i].content);
    if (cost > remaining) break;
    history.unshift(input.history[i]);
    remaining -= cost;
  }
  // Never open the history with a dangling assistant turn.
  while (history[0]?.role === 'assistant') {
    remaining += msgCost(history.shift()!.content);
  }

  // The pictures themselves are attached by the caller (attachImages).
  const finalUser: ChatMessage = {
    role: 'user',
    content: userMessage(
      input.question,
      used,
      input.instructions,
      input.inventory,
      input.mentions,
      input.chatQuestions,
    ),
  };
  const messages: ChatMessage[] = [
    { role: 'system', content: input.system },
    ...history.map((h) => ({ role: h.role, content: h.content })),
    finalUser,
  ];

  return {
    messages,
    used,
    dropped,
    historyTurns: history.length,
    estimatedTokens: budgetTokens - remaining,
  };
}

/**
 * The used excerpts that were given a picture, in attachment order: load
 * their frames and pass them, in this order, to attachImages.
 */
export function withPictures(used: NumberedHit[]): NumberedHit[] {
  return used
    .filter((h) => h.imageIndex)
    .sort((a, b) => a.imageIndex! - b.imageIndex!);
}

/** The prompt with the loaded pictures on its final user message. */
export function attachImages(
  prompt: BuiltPrompt,
  images: string[],
): BuiltPrompt {
  if (images.length === 0) return prompt;
  const messages = [...prompt.messages];
  messages[messages.length - 1] = { ...messages[messages.length - 1], images };
  return { ...prompt, messages };
}

const emptyHit: ContextHit = {
  chunkId: '',
  documentId: '',
  filename: '',
  modality: '',
  content: '',
  startMs: -1,
  endMs: -1,
  similarity: 0,
};
