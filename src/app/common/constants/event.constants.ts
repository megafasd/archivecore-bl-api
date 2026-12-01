/**
 * Domain events on the Redis bus. conversation.deleted and document.deleted are
 * published by the service layer; their shapes mirror
 * ../archivecore-sl-service/src/app/common/constants/event.constants.ts and must stay in sync.
 */
export const EVENTS = {
  conversationDeleted: 'conversation.deleted',
  /** service layer -> document module removes files, ingestion module cancels the job. */
  documentDeleted: 'document.deleted',
  /** ingestion module -> document module relays it to the browser over SSE. */
  documentProgress: 'document.progress',
} as const;

export interface DocumentDeletedEvent {
  documentId: string;
  conversationId: string;
}

export interface DocumentProgressEvent {
  documentId: string;
  status: string;
  /** 0..1 within the current stage, when known. */
  progress?: number;
  message?: string;
  error?: string;
  durationMs?: number;
}

export const EVENT_BUS_CLIENT = 'EVENT_BUS_CLIENT';
