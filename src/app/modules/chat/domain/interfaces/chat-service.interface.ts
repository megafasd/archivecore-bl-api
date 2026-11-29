import type { Personality } from '../utils/personality.util';
import type { AnswerEvent } from '../types/answer-event.types';

/** The RAG loop. */
export abstract class IChatService {
  /**
   * Answers one user message:
   * condense -> embed -> hybrid search -> threshold -> budgeted prompt -> stream -> persist.
   * Aborting `signal` stops generation (the browser disconnected).
   */
  /**
   * 409 when a file sent with the message is still being processed: it has no
   * chunks yet, so the answer could not use it. Unknown ids, other chats' files
   * and failed files are ignored here, as `answer` ignores them.
   */
  abstract assertAttachmentsReady(
    conversationId: string,
    attachmentIds: string[],
  ): Promise<void>;

  abstract answer(
    conversationId: string,
    text: string,
    signal: AbortSignal,
    attachmentIds?: string[],
    personality?: Personality,
    applyCorrections?: boolean,
  ): AsyncGenerator<AnswerEvent>;
}
