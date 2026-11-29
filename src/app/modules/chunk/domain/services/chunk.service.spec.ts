import { BadRequestException, ConflictException } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { of } from 'rxjs';
import { Chunk } from 'src/app/common-proto/messages/domain_knowledge/chunk/chunk_entities';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { LOW_CONFIDENCE_LINE } from 'src/app/modules/ingestion/domain/utils/confidence.util';
import { ChunkService, MAX_CONTENT_LENGTH } from './chunk.service';

const ID = '0192f3a0-0000-7000-8000-000000000001';
const chunk = (content: string): Chunk => ({
  id: ID,
  documentId: '0192f3a0-0000-7000-8000-0000000000d1',
  chunkIndex: 0,
  content,
  tokenCount: 1,
  startMs: -1,
  endMs: -1,
  framePath: '',
  embeddingDim: 2,
  embeddingPreview: [],
  edited: false,
  page: 0,
});

describe('ChunkService', () => {
  let client: {
    getChunk: jest.Mock;
    getDocument: jest.Mock;
    listChunks: jest.Mock;
    updateChunk: jest.Mock;
  };
  let ollama: { embedDocuments: jest.Mock };
  let service: ChunkService;

  beforeEach(() => {
    client = {
      getChunk: jest.fn(() => of({ chunk: chunk('old lyric') })),
      // The same knowledge client also serves documents (for the file name).
      getDocument: jest.fn(() => of({ document: { filename: 'song.mp3' } })),
      listChunks: jest.fn(),
      updateChunk: jest.fn((req: { content: string }) =>
        of({ chunk: { ...chunk(req.content), edited: true } }),
      ),
    };
    ollama = { embedDocuments: jest.fn().mockResolvedValue([[0.1, 0.2]]) };
    const grpc = { getService: () => client } as unknown as ClientGrpc;
    service = new ChunkService(grpc, ollama as unknown as OllamaService);
    service.onModuleInit();
  });

  it('re-embeds a correction (with its file name, as at ingestion) and drops the low-confidence marker', async () => {
    const saved = await service.correctChunk(
      ID,
      `  fixed lyric\n${LOW_CONFIDENCE_LINE}\n`,
    );
    expect(ollama.embedDocuments).toHaveBeenCalledWith([
      'File: song.mp3\nfixed lyric',
    ]);
    expect(client.updateChunk).toHaveBeenCalledWith(
      expect.objectContaining({
        id: ID,
        content: 'fixed lyric',
        embedding: [0.1, 0.2],
      }),
    );
    expect(saved.edited).toBe(true);
  });

  it('rejects an empty or oversized correction', async () => {
    await expect(service.correctChunk(ID, '   ')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.correctChunk(ID, 'x'.repeat(MAX_CONTENT_LENGTH + 1)),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(client.updateChunk).not.toHaveBeenCalled();
  });

  it('replaces only the matched occurrences, guarded by the text it read', async () => {
    client.getChunk.mockReturnValue(
      of({ chunk: chunk('a cat and a cat, catalog') }),
    );
    const { chunk: saved, starts } = await service.replaceInChunk(
      ID,
      'cat',
      'dog',
      [2, 12],
    );
    expect(saved.content).toBe('a dog and a dog, catalog');
    expect(starts).toEqual([2, 12]);
    // Compare-and-set: the service layer refuses it if the chunk changed meanwhile.
    expect(client.updateChunk).toHaveBeenCalledWith(
      expect.objectContaining({ expectedContent: 'a cat and a cat, catalog' }),
    );
  });

  it('without offsets, replaces a unique occurrence and refuses an ambiguous one', async () => {
    client.getChunk.mockReturnValue(of({ chunk: chunk('one cat here') }));
    await expect(
      service.replaceInChunk(ID, 'cat', 'dog'),
    ).resolves.toMatchObject({ chunk: { content: 'one dog here' } });

    client.getChunk.mockReturnValue(of({ chunk: chunk('a cat and a cat') }));
    await expect(
      service.replaceInChunk(ID, 'cat', 'dog'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers 409 when the text is no longer in the chunk', async () => {
    client.getChunk.mockReturnValue(of({ chunk: chunk('already fixed') }));
    await expect(
      service.replaceInChunk(ID, 'cat', 'dog'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns no offsets for undo when saving moved the replaced text', async () => {
    client.getChunk.mockReturnValue(
      of({ chunk: chunk(`la la\n${LOW_CONFIDENCE_LINE}\nOn screen: a cat`) }),
    );
    const { chunk: saved, starts } = await service.replaceInChunk(
      ID,
      'cat',
      'dog',
    );
    expect(saved.content).toBe('la la\nOn screen: a dog');
    expect(starts).toEqual([]);
  });

  it('pages through every chunk of a document', async () => {
    client.listChunks
      .mockReturnValueOnce(
        of({ count: 101, items: Array(100).fill(chunk('a')) }),
      )
      .mockReturnValueOnce(of({ count: 101, items: [chunk('b')] }));
    const all = await service.listChunks('doc');
    expect(all).toHaveLength(101);
    expect(client.listChunks).toHaveBeenLastCalledWith({
      documentId: 'doc',
      page: 2,
      limit: 100,
    });
  });
});
