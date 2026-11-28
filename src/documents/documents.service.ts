import {
  BadRequestException,
  Injectable,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { rm } from 'node:fs/promises';
import { Document } from '../generated/rag';
import { RagClient } from '../grpc/rag-client';
import { IngestionService } from '../ingestion/ingestion.service';
import { detectModality, SUPPORTED_EXTENSIONS } from '../ingestion/modality';
import { StorageService } from '../storage/storage.service';

export type Scope =
  { scope: 'library' } | { scope: 'conversation'; conversationId: string };

@Injectable()
export class DocumentsService {
  constructor(
    private readonly rag: RagClient,
    private readonly storage: StorageService,
    private readonly ingestion: IngestionService,
  ) {}

  /** Registers an uploaded file, moves it into storage and queues it for ingestion. */
  async upload(
    file: Express.Multer.File | undefined,
    target: Scope,
  ): Promise<Document> {
    if (!file)
      throw new BadRequestException('multipart field "file" is required');
    // Multer decodes the filename as latin1; browsers send UTF-8.
    const filename = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const modality = detectModality(filename, file.mimetype);
    if (!modality) {
      await rm(file.path, { force: true });
      throw new UnsupportedMediaTypeException(
        `Unsupported file type. Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`,
      );
    }

    const doc = await this.rag.documents.create({
      filename,
      mime: file.mimetype,
      modality,
      scope: target.scope,
      conversationId:
        target.scope === 'conversation' ? target.conversationId : '',
      sizeBytes: file.size,
    });
    try {
      await this.storage.adoptUpload(file.path, doc.id, filename);
    } catch (e) {
      await this.rag.documents.delete({ id: doc.id });
      throw e;
    }
    this.ingestion.enqueue(doc.id);
    return doc;
  }

  async delete(id: string) {
    this.ingestion.cancel(id);
    await this.rag.documents.delete({ id });
    await this.storage.removeDocument(id);
  }

  /** Deletes a conversation; the database cascades to its messages and attachments, this removes their files. */
  async deleteConversation(conversationId: string) {
    const { documents } = await this.rag.documents.list({
      scope: 'conversation',
      conversationId,
    });
    for (const d of documents) this.ingestion.cancel(d.id);
    await this.rag.conversations.delete({ id: conversationId });
    for (const d of documents) await this.storage.removeDocument(d.id);
  }
}
