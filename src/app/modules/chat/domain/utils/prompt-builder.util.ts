import type { ChatMessage } from 'src/app/modules/ai/domain/services/ollama.service';

export interface ContextHit {
  chunkId: string;
  documentId: string;
  filename: string;
  modality: string;
  content: string;
  startMs: number;
  endMs: number;
  similarity: number;
  /** Stored keyframe of a video chunk, relative to the storage root. */
  framePath?: string;
  /** Base64 keyframe(s) sent to the vision model alongside the text. */
  images?: string[];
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
  /** Lines placed just before the question, e.g. the user's correction. */
  instructions?: string[];
  /**
   * Inventory route only: what the user has shared, from a structured lookup.
   * It replaces excerpts for questions about what is available.
   */
  inventory?: InventoryItem[];
  count: (text: string) => number;
}

export interface NumberedHit extends ContextHit {
  /** Citation number shown to the model and the user, 1-based. */
  n: number;
  /** Whether this excerpt carries its file's note (only the first one per file does). */
  showNote: boolean;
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
 * "(transcript corrected by the user)" on an edited chunk, and the file's
 * note on a second line when `showNote` is set.
 */
function hitHeader(hit: ContextHit, n: number, showNote = false): string {
  const when =
    hit.startMs >= 0
      ? ` @ ${formatMs(hit.startMs)}–${formatMs(hit.endMs)}`
      : '';
  const corrected = hit.edited
    ? hit.modality === 'text'
      ? ' (wording corrected by the user)'
      : ' (wording corrected by the user)'
    : '';
  const sent = hit.focus ? ' (the item the user is asking about)' : '';
  const header = `[${n}] ${hit.filename} (${hit.modality}${when})${sent}${corrected}`;
  const note = showNote && hit.note?.trim() ? hit.note.trim() : '';
  return note
    ? `${header}\nNote from the user about this item: ${note}`
    : header;
}

function contextBlock(hits: NumberedHit[]): string {
  return hits
    .map(
      (h) =>
        `${hitHeader(h, h.n, h.showNote)}\n${h.content.replace('Transcript: low confidence', 'Accuracy: low confidence')}`,
    )
    .join('\n\n');
}

/** Small models copy the [n] habit even with no excerpts; say so explicitly. */
export const NO_CONTEXT_NOTE =
  '(Nothing the user has shared is relevant to this question. Answer without citation numbers.)';

/** Inventory lines listed in full; above this, the newest are listed and all are counted. */
export const INVENTORY_LIST_MAX = 150;

export const INVENTORY_HEADING =
  'Items the user has shared (complete list; these are not excerpts, so never cite them):';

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
): string {
  const lead = instructions.map((l) => `${l}\n`).join('');
  if (inventory) {
    return `${lead}${question}\n\n${inventoryBlock(inventory)}\n\n${INVENTORY_NOTE}`;
  }
  if (hits.length === 0) return `${lead}${question}\n\n${NO_CONTEXT_NOTE}`;
  return (
    `Excerpts from the user's material that may be relevant (cite them as [n]):\n\n` +
    `${contextBlock(hits)}\n\n---\n${focusLine(hits)}${lead}Question: ${question}`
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
      ? `this item the user sent: ${names[0]}`
      : `these items the user sent: ${names.join(', ')}`;
  return `The question is about ${which}. Answer from its excerpts; use other excerpts only if they clearly help.\n`;
}

/**
 * Assembles the final chat messages within a token budget.
 *
 * Order of priority: system prompt and question (always), then a reserved
 * slice for recent history, then as many context chunks as fit (best first),
 * then any history that fits in what is left. Images are counted at a flat
 * estimated cost.
 */
export function buildPrompt(input: PromptInput): BuiltPrompt {
  const { count, budgetTokens } = input;
  const tokensPerImage = input.tokensPerImage ?? 0;
  const msgCost = (text: string) => count(text) + PER_MESSAGE_OVERHEAD;

  const fixed =
    msgCost(input.system) +
    msgCost(
      userMessage(input.question, [], input.instructions, input.inventory),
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
  for (const hit of input.hits) {
    const n = used.length + 1;
    const showNote = !!hit.note?.trim() && !notedFiles.has(hit.documentId);
    const cost =
      count(`${hitHeader(hit, n, showNote)}\n${hit.content}\n\n`) +
      (hit.images?.length ?? 0) * tokensPerImage +
      (used.length === 0 ? contextIntro : 0);
    if (cost <= remaining) {
      used.push({ ...hit, n, showNote });
      if (showNote) notedFiles.add(hit.documentId);
      remaining -= cost;
    } else {
      dropped.push(hit);
    }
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

  const images = used.flatMap((h) => h.images ?? []);
  const finalUser: ChatMessage = {
    role: 'user',
    content: userMessage(
      input.question,
      used,
      input.instructions,
      input.inventory,
    ),
    ...(images.length ? { images } : {}),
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
