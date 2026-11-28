import {
  BadRequestException,
  Injectable,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { rm } from 'node:fs/promises';
import {
  INGEST_QUEUE,
  IngestJob,
  KnowledgeClient,
  StorageService,
} from '@app/common';
import { Document } from '@app/contracts/knowledge';
import { detectModality, SUPPORTED_EXTENSIONS } from '@app/ingestion';

export type Scope =
  { scope: 'library' } | { scope: 'conversation'; conversationId: string };

@Injectable()
export class DocumentsService {
  constructor(
    private readonly knowledge: KnowledgeClient,
    private readonly storage: StorageService,
    @InjectQueue(INGEST_QUEUE) private readonly queue: Queue<IngestJob>,
  ) {}

  /**
   * Registers an upload with knowledge-service, moves the file into shared
   * storage and queues it for ingestion-worker. Returns at once; progress
   * arrives over document.progress events.
   */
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

    const doc = await this.knowledge.documents.create({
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
      // jobId = document id: a document is never queued twice.
      await this.queue.add(
        'ingest',
        { documentId: doc.id },
        { jobId: doc.id, removeOnComplete: 500, removeOnFail: 500 },
      );
    } catch (e) {
      await this.knowledge.documents.delete({ id: doc.id });
      throw e;
    }
    return doc;
  }

  /**
   * Deletes the record. Files and any running job are cleaned up by the
   * document.deleted event that knowledge-service publishes.
   */
  async delete(id: string) {
    await this.knowledge.documents.delete({ id });
  }
}
