import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';

export type UploadTarget =
  { scope: 'library' } | { scope: 'conversation'; conversationId: string };

export abstract class IDocumentUploadService {
  /**
   * Registers an upload with the service layer, moves the file into storage
   * and queues it for ingestion. Returns at once; progress arrives over
   * document.progress events.
   */
  abstract upload(
    file: Express.Multer.File | undefined,
    target: UploadTarget,
  ): Promise<Document>;
}
