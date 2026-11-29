import {
  BadRequestException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import type { IngestJob } from 'src/app/common/constants/queue.constants';
import { StorageService } from 'src/app/common/services/storage.service';
import { IDocumentService } from '../interfaces/document-service.interface';
import { DocumentUploadService } from './document-upload.service';

jest.mock('node:fs/promises', () => ({ rm: jest.fn() }));

const file = (originalname: string, mimetype: string) =>
  ({ originalname, mimetype, path: '/tmp/x', size: 5 }) as Express.Multer.File;
const doc = { id: 'd1', filename: 'a.txt' } as Document;

describe('DocumentUploadService', () => {
  let documents: jest.Mocked<
    Pick<IDocumentService, 'createDocument' | 'deleteDocument'>
  >;
  let storage: { adoptUpload: jest.Mock };
  let queue: { add: jest.Mock };
  let service: DocumentUploadService;

  beforeEach(() => {
    documents = {
      createDocument: jest.fn().mockResolvedValue(doc),
      deleteDocument: jest.fn().mockResolvedValue(undefined),
    };
    storage = { adoptUpload: jest.fn().mockResolvedValue('/data/x') };
    queue = { add: jest.fn().mockResolvedValue(undefined) };
    service = new DocumentUploadService(
      documents as unknown as IDocumentService,
      storage as unknown as StorageService,
      queue as unknown as Queue<IngestJob>,
    );
  });

  it('registers, stores and queues a library upload', async () => {
    await expect(
      service.upload(file('a.txt', 'text/plain'), { scope: 'library' }),
    ).resolves.toBe(doc);
    expect(documents.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: 'a.txt',
        modality: 'text',
        scope: 'library',
        conversationId: '',
      }),
    );
    expect(queue.add).toHaveBeenCalledWith(
      'ingest',
      { documentId: 'd1' },
      expect.objectContaining({ jobId: 'd1' }),
    );
  });

  it('passes the conversation of an attachment', async () => {
    await service.upload(file('a.txt', 'text/plain'), {
      scope: 'conversation',
      conversationId: 'c1',
    });
    expect(documents.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'conversation', conversationId: 'c1' }),
    );
  });

  it('requires a file', async () => {
    await expect(
      service.upload(undefined, { scope: 'library' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses an unsupported type before registering it', async () => {
    await expect(
      service.upload(file('a.exe', 'application/octet-stream'), {
        scope: 'library',
      }),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    expect(documents.createDocument).not.toHaveBeenCalled();
  });

  it('deletes the record when queueing fails', async () => {
    queue.add.mockRejectedValue(new Error('redis down'));
    await expect(
      service.upload(file('a.txt', 'text/plain'), { scope: 'library' }),
    ).rejects.toThrow('redis down');
    expect(documents.deleteDocument).toHaveBeenCalledWith('d1');
  });
});
