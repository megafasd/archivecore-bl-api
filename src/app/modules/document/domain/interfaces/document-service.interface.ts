import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import {
  CreateDocumentRequest,
  UpdateDocumentStatusRequest,
} from 'src/app/common-proto/messages/domain_knowledge/document/document_service';

export interface DocumentFilter {
  /** library | conversation; unset = any. */
  scope?: string;
  /** Unset = any conversation. */
  conversationId?: string;
}

/** Documents in the service layer's knowledge domain. Failures surface as HttpExceptions. */
export abstract class IDocumentService {
  abstract createDocument(payload: CreateDocumentRequest): Promise<Document>;

  /** 404 when it does not exist. */
  abstract getDocument(id: string): Promise<Document>;

  /** Every matching document (all pages), newest first. */
  abstract listDocuments(filter: DocumentFilter): Promise<Document[]>;

  abstract updateDocumentStatus(
    payload: UpdateDocumentStatusRequest,
  ): Promise<Document>;

  /** Empty clears the note. */
  abstract updateDocumentNote(id: string, note: string): Promise<Document>;

  /** The service layer publishes document.deleted; files and jobs are cleaned up from that. */
  abstract deleteDocument(id: string): Promise<void>;
}
