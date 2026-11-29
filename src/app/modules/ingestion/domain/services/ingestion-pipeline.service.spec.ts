import { HttpException } from '@nestjs/common';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import { loadConfig } from 'src/app/common/configs/app.config';
import { EventBusService } from 'src/app/common/services/event-bus.service';
import { StorageService } from 'src/app/common/services/storage.service';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { WhisperService } from 'src/app/modules/ai/domain/services/whisper.service';
import { IChunkService } from 'src/app/modules/chunk/domain/interfaces/chunk-service.interface';
import { IDocumentService } from 'src/app/modules/document/domain/interfaces/document-service.interface';
import { IngestionPipelineService } from './ingestion-pipeline.service';

const ID = 'doc-1';
const doc = { id: ID, filename: 'a.txt', modality: 'text' } as Document;

describe('IngestionPipelineService cancellation', () => {
  const setup = () => {
    const documentService = {
      getDocument: jest.fn().mockResolvedValue(doc),
      updateDocumentStatus: jest.fn().mockResolvedValue(doc),
    };
    const chunkService = { createChunks: jest.fn() };
    const storage = {
      sourcePath: () => '/nowhere/source.txt',
      workDir: () => '/nowhere/work',
    };
    const pipeline = new IngestionPipelineService(
      loadConfig({}),
      documentService as unknown as IDocumentService,
      chunkService as unknown as IChunkService,
      {} as OllamaService,
      {} as WhisperService,
      storage as unknown as StorageService,
      { publish: jest.fn() } as unknown as EventBusService,
    );
    return { pipeline, documentService, chunkService };
  };

  it('stops quietly, without marking it failed, when the document was deleted elsewhere', async () => {
    const t = setup();
    // Deleted through another process: this one never saw document.deleted.
    t.documentService.updateDocumentStatus.mockRejectedValue(
      new HttpException('document doc-1 not found', 404),
    );
    await t.pipeline.run(ID);
    expect(t.documentService.updateDocumentStatus).toHaveBeenCalledTimes(1);
    expect(t.documentService.updateDocumentStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed' }),
    );
    expect(t.chunkService.createChunks).not.toHaveBeenCalled();
  });

  it('skips a job cancelled while queued, and forgets the cancel afterwards', async () => {
    const t = setup();
    t.pipeline.cancel(ID);
    await t.pipeline.run(ID);
    expect(t.documentService.getDocument).not.toHaveBeenCalled();

    // A later run of the same id (re-index) is not blocked by the old cancel.
    await t.pipeline.run(ID);
    expect(t.documentService.getDocument).toHaveBeenCalledTimes(1);
  });

  it('still records a real failure', async () => {
    const t = setup();
    // The source file does not exist, so extraction fails.
    await t.pipeline.run(ID);
    expect(t.documentService.updateDocumentStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'failed' }),
    );
  });
});
