import type {
  CorrectionView,
  DoneView,
  RetrievalView,
} from '../utils/views.util';

/**
 * One step of an answer. Each becomes one server-sent event of the same name:
 *   correction? -> retrieval -> token* -> done
 * (Replaces the ChatEvent message of the removed chat.proto: chat runs in-process.)
 */
export type AnswerEvent =
  | { event: 'retrieval'; data: RetrievalView }
  | { event: 'correction'; data: CorrectionView }
  | { event: 'token'; data: { text: string } }
  | { event: 'done'; data: DoneView };
