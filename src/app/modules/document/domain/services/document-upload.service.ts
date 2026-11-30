import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { rm } from 'node:fs/promises';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import {
  INGEST_QUEUE,
  IngestJob,
} from 'src/app/common/constants/queue.constants';
import { StorageService } from 'src/app/common/services/storage.service';
import {
  hasAudio,
  hasVideo,
} from 'src/app/modules/ai/domain/utils/ffmpeg.util';
import {
  detectModality,
  Modality,
  SUPPORTED_EXTENSIONS,
} from 'src/app/modules/ingestion/domain/utils/modality.util';
import { IDocumentService } from '../interfaces/document-service.interface';
import {
  IDocumentUploadService,
  UploadTarget,
} from '../interfaces/document-upload-service.interface';

/**
 * A "video" with no moving picture but with sound is ingested as audio.
 * Browsers label every .webm video/webm, voice notes included, and the video
 * pipeline failed on them ("Output file #0 does not contain any stream").
 * If the probe fails, the file keeps its detected modality and ingestion
 * reports what is wrong, as before.
 */
async function audioOnlyAsAudio(
  modality: Modality,
  path: string,
): Promise<Modality> {
  if (modality !== 'video') return modality;
  try {
    if (!(await hasVideo(path)) && (await hasAudio(path))) return 'audio';
  } catch {
    // Unreadable here: let ingestion say so.
  }
  return modality;
}

@Injectable()
export class DocumentUploadService extends IDocumentUploadService {
  constructor(
    private readonly documentService: IDocumentService,
    private readonly storage: StorageService,
    @InjectQueue(INGEST_QUEUE) private readonly queue: Queue<IngestJob>,
  ) {
    super();
  }

  async upload(
    file: Express.Multer.File | undefined,
    target: UploadTarget,
  ): Promise<Document> {
    if (!file)
      throw new BadRequestException('multipart field "file" is required');
    // Multer decodes the filename as latin1; browsers send UTF-8.
    const filename = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const detected = detectModality(filename, file.mimetype);
    if (!detected) {
      await rm(file.path, { force: true });
      throw new UnsupportedMediaTypeException(
        `Unsupported file type. Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`,
      );
    }
    // Nothing to extract: refuse now, rather than register and queue a
    // document that can only fail ("No content could be extracted").
    if (file.size === 0) {
      await rm(file.path, { force: true });
      throw new BadRequestException(`${filename} is empty.`);
    }
    const modality = await audioOnlyAsAudio(detected, file.path);

    const doc = await this.documentService.createDocument({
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
      await this.documentService.deleteDocument(doc.id);
      throw e;
    }
    return doc;
  }

  async reindex(documentId: string): Promise<Document> {
    const doc = await this.documentService.getDocument(documentId);
    if (doc.status !== 'ready' && doc.status !== 'failed')
      throw new ConflictException(
        `${doc.filename} is still being processed (${doc.status})`,
      );
    const queued = await this.documentService.updateDocumentStatus({
      id: doc.id,
      status: 'queued',
      error: '',
      durationMs: 0,
    });
    // A fresh job id: the first run's id is kept by removeOnComplete, and
    // BullMQ ignores a job whose id it still has.
    await this.queue.add(
      'ingest',
      { documentId: doc.id },
      {
        jobId: `${doc.id}:reindex:${Date.now()}`,
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    );
    return queued;
  }
}
