import type { Message } from '@app/contracts/conversation';

/**
 * Shapes the browser receives. chat-service builds them; api-gateway relays
 * them unchanged and uses toMessageView for the history endpoint.
 */

/** Sent before the answer so the retrieval step is visible. */
export interface RetrievalView {
  query: string;
  threshold: number;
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
    tokenCount: number;
    hasFrame: boolean;
    /** Citation number when the chunk went into the prompt. */
    n: number | null;
    /** From a file the user sent or pointed at (no similarity cutoff). */
    focus: boolean;
    reason: 'used' | 'below-threshold' | 'over-budget';
  }>;
  estimatedPromptTokens: number;
  historyTurns: number;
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
  };
}
