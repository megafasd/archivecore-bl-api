import type { ChatMessage } from '../ai/ollama.service';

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
  count: (text: string) => number;
}

export interface NumberedHit extends ContextHit {
  /** Citation number shown to the model and the user, 1-based. */
  n: number;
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

function hitHeader(hit: ContextHit, n: number): string {
  const when =
    hit.startMs >= 0
      ? ` @ ${formatMs(hit.startMs)}–${formatMs(hit.endMs)}`
      : '';
  return `[${n}] ${hit.filename} (${hit.modality}${when})`;
}

function contextBlock(hits: NumberedHit[]): string {
  return hits.map((h) => `${hitHeader(h, h.n)}\n${h.content}`).join('\n\n');
}

/** Small models copy the [n] habit even with no excerpts; say so explicitly. */
export const NO_CONTEXT_NOTE =
  "(No excerpts from the user's files are relevant to this question. Answer without citation numbers.)";

function userMessage(question: string, hits: NumberedHit[]): string {
  if (hits.length === 0)
    return `${question}

${NO_CONTEXT_NOTE}`;
  return (
    `Excerpts from the user's files that may be relevant (cite them as [n]):\n\n` +
    `${contextBlock(hits)}\n\n---\nQuestion: ${question}`
  );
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
    msgCost(input.system) + msgCost(userMessage(input.question, []));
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
    count(userMessage('', [{ ...emptyHit, n: 1 }])) -
    count(hitHeader(emptyHit, 1));
  for (const hit of input.hits) {
    const n = used.length + 1;
    const cost =
      count(`${hitHeader(hit, n)}\n${hit.content}\n\n`) +
      (hit.images?.length ?? 0) * tokensPerImage +
      (used.length === 0 ? contextIntro : 0);
    if (cost <= remaining) {
      used.push({ ...hit, n });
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
    content: userMessage(input.question, used),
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
