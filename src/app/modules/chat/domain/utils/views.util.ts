import type { Route } from './focus.util';
import type { InventoryItem } from './prompt-builder.util';
import type { Mention } from './relevance.util';
import type { Message } from 'src/app/common-proto/messages/domain_conversation/message/message_entities';

/**
 * Shapes the browser receives. The chat module builds them; the controllers relay
 * them unchanged, and the history endpoint uses toMessageView.
 */

/** Sent before the answer so the retrieval step is visible. */
export interface RetrievalView {
  /** Which retriever answered: hybrid search, a structured lookup, or none. */
  route: Route;
  /** Inventory route: the items the structured lookup returned. */
  items?: InventoryItem[];
  /**
   * No excerpt passed the gate, but these files mention the question's names
   * or codes; the model was told so instead of "nothing is relevant".
   */
  mentions: Mention[];
  query: string;
  /** Cosine cutoff used when the reranker did not score the hits. */
  threshold: number;
  /** Reranker cutoff, or null when the hits were not reranked (off or unavailable). */
  rerankThreshold: number | null;
  hits: Array<{
    chunkId: string;
    documentId: string;
    filename: string;
    modality: string;
    content: string;
    startMs: number;
    endMs: number;
    similarity: number;
    vectorRank: number;
    textRank: number;
    rrfScore: number;
    /** Cross-encoder relevance (0..1), or null when not reranked. */
    rerankScore: number | null;
    tokenCount: number;
    hasFrame: boolean;
    /** 1-based PDF page, 0 when not paged. */
    page: number;
    /** Citation number when the chunk went into the prompt. */
    n: number | null;
    /** From a file the user sent or pointed at (no similarity cutoff). */
    focus: boolean;
    /** Why the hit counted as relevant, or null when it did not. */
    keptBy: KeptBy | null;
    /** The wording was corrected for this conversation (an override). */
    overridden: boolean;
    reason: 'used' | 'below-threshold' | 'over-budget';
  }>;
  estimatedPromptTokens: number;
  historyTurns: number;
}

/** What let a hit through: the user pointed at its file, or one of the relevance tests. */
export type KeptBy = 'focus' | 'rerank' | 'similarity' | 'keyword';

/**
 * Sent when the user's message corrects a transcript or states a fact about a
 * file. Developer mode confirms each edit on a card; Normal mode applies a
 * confident one at once (see apply-correction.util).
 */
export interface CorrectionView {
  /** The wording the user gave. */
  wrong: string;
  right: string;
  edits: Array<{
    chunkId: string;
    documentId: string;
    filename: string;
    modality: string;
    startMs: number;
    endMs: number;
    /** Exact text to replace in the chunk, and its replacement. */
    before: string;
    after: string;
    /** Character offsets of the matched occurrences: only these change. */
    starts: number[];
    /**
     * library: applied as an override for this conversation only (other chats
     * keep the original); conversation: this chat's own attachment, edited.
     */
    scope: 'library' | 'conversation';
    /** The chunk text around the change. */
    context: string;
    /** How many times `before` appears in this chunk (matched or not). */
    occurrences: number;
    /**
     * The matched stretch contains the exact words the user called wrong (not
     * just a similar-looking line): safe to apply without asking.
     */
    confident: boolean;
  }>;
  /** A stated fact to add to a file's note. */
  note: { documentId: string; filename: string; text: string } | null;
}

/** A file sent with a user message (messages.attachments). */
export interface MessageAttachment {
  documentId: string;
  filename: string;
  modality: string;
}

/** Stored with each assistant message (messages.citations). */
export interface Citation {
  n: number;
  chunkId: string;
  documentId: string;
  filename: string;
  modality: string;
  startMs: number;
  endMs: number;
  similarity: number;
  snippet: string;
  hasFrame: boolean;
  /** 1-based PDF page, 0 when not paged (and on answers saved before pages existed). */
  page?: number;
  /** True when the answer text actually references [n]. */
  cited: boolean;
}

export type MessageView = ReturnType<typeof toMessageView>;

export interface DoneView {
  message: MessageView;
  usage: {
    promptTokens: number;
    completionTokens: number;
    estimatedPromptTokens: number;
  };
}

export function toMessageView(m: Message) {
  return {
    id: m.id,
    conversationId: m.conversationId,
    role: m.role,
    content: m.content,
    citations: JSON.parse(m.citationsJson || '[]') as Citation[],
    attachments: JSON.parse(m.attachmentsJson || '[]') as MessageAttachment[],
    promptTokens: m.promptTokens,
    completionTokens: m.completionTokens,
    createdAt: m.createdAt,
    /** The personality that wrote an answer; 'neutral' for user messages and older rows. */
    personality: m.personality || 'neutral',
  };
}
