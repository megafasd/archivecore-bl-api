import { ConflictException, NotFoundException } from '@nestjs/common';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import { loadConfig } from 'src/app/common/configs/app.config';
import { StorageService } from 'src/app/common/services/storage.service';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { IChunkService } from 'src/app/modules/chunk/domain/interfaces/chunk-service.interface';
import { IConversationService } from 'src/app/modules/conversation/domain/interfaces/conversation-service.interface';
import { IMessageService } from 'src/app/modules/conversation/domain/interfaces/message-service.interface';
import { IDocumentService } from 'src/app/modules/document/domain/interfaces/document-service.interface';
import { ChatService } from './chat.service';

const CONV = 'c1';
const doc = (id: string, status: string, conversationId = CONV) =>
  ({ id, filename: `${id}.mp3`, status, conversationId }) as Document;

describe('ChatService.assertAttachmentsReady', () => {
  let docs: Record<string, Document>;
  let service: ChatService;

  beforeEach(() => {
    docs = {};
    const documentService = {
      getDocument: jest.fn((id: string) =>
        docs[id]
          ? Promise.resolve(docs[id])
          : Promise.reject(new NotFoundException()),
      ),
    };
    service = new ChatService(
      loadConfig({}),
      documentService as unknown as IDocumentService,
      {} as IChunkService,
      {} as IConversationService,
      {} as IMessageService,
      {} as OllamaService,
      {} as StorageService,
    );
  });

  it('passes when every attachment is ready or failed', async () => {
    docs = { a: doc('a', 'ready'), b: doc('b', 'failed') };
    await expect(
      service.assertAttachmentsReady(CONV, ['a', 'b']),
    ).resolves.toBeUndefined();
  });

  it('refuses while an attachment is still processing, naming it', async () => {
    docs = { a: doc('a', 'ready'), b: doc('b', 'transcribing') };
    const err = await service
      .assertAttachmentsReady(CONV, ['a', 'b'])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as Error).message).toContain('b.mp3 (transcribing)');
  });

  it("ignores unknown ids and other chats' files, as answer() does", async () => {
    docs = { x: doc('x', 'queued', 'other') };
    await expect(
      service.assertAttachmentsReady(CONV, ['x', 'missing']),
    ).resolves.toBeUndefined();
  });
});
