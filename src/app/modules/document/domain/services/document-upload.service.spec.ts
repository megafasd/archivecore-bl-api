import {
  BadRequestException,
  ConflictException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { rm } from 'node:fs/promises';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import type { IngestJob } from 'src/app/common/constants/queue.constants';
import { StorageService } from 'src/app/common/services/storage.service';
import {
  hasAudio,
  hasVideo,
} from 'src/app/modules/ai/domain/utils/ffmpeg.util';
import { IDocumentService } from '../interfaces/document-service.interface';
import { DocumentUploadService } from './document-upload.service';

jest.mock('node:fs/promises', () => ({ rm: jest.fn() }));
jest.mock('src/app/modules/ai/domain/utils/ffmpeg.util', () => ({
  hasVideo: jest.fn(),
  hasAudio: jest.fn(),
}));
const probeVideo = hasVideo as jest.Mock;
const probeAudio = hasAudio as jest.Mock;

const file = (originalname: string, mimetype: string) =>
  ({ originalname, mimetype, path: '/tmp/x', size: 5 }) as Express.Multer.File;
const doc = { id: 'd1', filename: 'a.txt' } as Document;

describe('DocumentUploadService', () => {
  let documents: jest.Mocked<
    Pick<
      IDocumentService,
      | 'createDocument'
      | 'deleteDocument'
      | 'getDocument'
      | 'updateDocumentStatus'
    >
  >;
  let storage: { adoptUpload: jest.Mock };
  let queue: { add: jest.Mock };
  let service: DocumentUploadService;

  beforeEach(() => {
    documents = {
      createDocument: jest.fn().mockResolvedValue(doc),
      deleteDocument: jest.fn().mockResolvedValue(undefined),
      getDocument: jest.fn().mockResolvedValue({ ...doc, status: 'ready' }),
      updateDocumentStatus: jest
        .fn()
        .mockResolvedValue({ ...doc, status: 'queued' }),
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

  it('refuses an empty file before registering it', async () => {
    const empty = { ...file('notes.txt', 'text/plain'), size: 0 };
    await expect(
      service.upload(empty, {
        scope: 'conversation',
        conversationId: 'c1',
      }),
    ).rejects.toThrow(new BadRequestException('notes.txt is empty.'));
    expect(documents.createDocument).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(rm).toHaveBeenCalledWith('/tmp/x', { force: true });
  });

  it('deletes the record when queueing fails', async () => {
    queue.add.mockRejectedValue(new Error('redis down'));
    await expect(
      service.upload(file('a.txt', 'text/plain'), { scope: 'library' }),
    ).rejects.toThrow('redis down');
    expect(documents.deleteDocument).toHaveBeenCalledWith('d1');
  });

  describe('a file labelled video', () => {
    beforeEach(() => {
      probeVideo.mockReset();
      probeAudio.mockReset();
    });
    const modalityOf = () =>
      (documents.createDocument.mock.calls[0][0] as { modality: string })
        .modality;

    it('is stored as audio when it has sound but no picture (a .webm voice note)', async () => {
      probeVideo.mockResolvedValue(false);
      probeAudio.mockResolvedValue(true);
      await service.upload(file('note.webm', 'video/webm'), {
        scope: 'library',
      });
      expect(probeVideo).toHaveBeenCalledWith('/tmp/x');
      expect(modalityOf()).toBe('audio');
    });

    it('stays video when it has a picture', async () => {
      probeVideo.mockResolvedValue(true);
      probeAudio.mockResolvedValue(true);
      await service.upload(file('clip.webm', 'video/webm'), {
        scope: 'library',
      });
      expect(modalityOf()).toBe('video');
    });

    it('stays video when it has neither (ingestion reports it)', async () => {
      probeVideo.mockResolvedValue(false);
      probeAudio.mockResolvedValue(false);
      await service.upload(file('empty.mp4', 'video/mp4'), {
        scope: 'library',
      });
      expect(modalityOf()).toBe('video');
    });

    it('stays video when the probe fails', async () => {
      probeVideo.mockRejectedValue(new Error('ffprobe: invalid data'));
      await service.upload(file('broken.mkv', 'video/x-matroska'), {
        scope: 'library',
      });
      expect(modalityOf()).toBe('video');
    });

    it('is the only kind of upload that is probed', async () => {
      await service.upload(file('a.mp3', 'audio/mpeg'), { scope: 'library' });
      await service.upload(file('a.txt', 'text/plain'), { scope: 'library' });
      expect(probeVideo).not.toHaveBeenCalled();
    });
  });

  describe('reindex', () => {
    it('queues the document again under a fresh job id', async () => {
      const queued = await service.reindex(doc.id);
      expect(queued.status).toBe('queued');
      expect(documents.updateDocumentStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: doc.id, status: 'queued', error: '' }),
      );
      const [, data, opts] = queue.add.mock.calls[0] as [
        string,
        IngestJob,
        { jobId: string },
      ];
      expect(data).toEqual({ documentId: doc.id });
      // Not the upload's job id, which BullMQ still remembers.
      expect(opts.jobId).not.toBe(doc.id);
      expect(opts.jobId.startsWith(`${doc.id}:reindex:`)).toBe(true);
    });

    it('refuses while the document is still being processed', async () => {
      documents.getDocument.mockResolvedValue({ ...doc, status: 'embedding' });
      await expect(service.reindex(doc.id)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(queue.add).not.toHaveBeenCalled();
    });
  });
});
