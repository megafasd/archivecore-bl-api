import type { AnswerEvent } from '../types/answer-event.types';

/** The RAG loop. */
export abstract class IChatService {
  /**
   * Answers one user message:
   * condense -> embed -> hybrid search -> threshold -> budgeted prompt -> stream -> persist.
   * Aborting `signal` stops generation (the browser disconnected).
   */
  abstract answer(
    conversationId: string,
    text: string,
    signal: AbortSignal,
    attachmentIds?: string[],
  ): AsyncGenerator<AnswerEvent>;
}
