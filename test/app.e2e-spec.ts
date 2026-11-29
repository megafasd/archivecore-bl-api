// HTTP contract of the business layer: route prefix and version, DTO
// validation, and gRPC errors mapped to HTTP statuses. Service-layer calls are
// mocked, so this needs neither Redis nor the service layer.
import { status } from '@grpc/grpc-js';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { setupGlobals } from 'src/app/common/bootstrap/globals.setup';
import { loadConfig } from 'src/app/common/configs/app.config';
import { handleGrpcError } from 'src/app/common/utils/grpc-error-handler.util';
import { ChatController } from 'src/app/modules/chat/domain/controllers/chat.controller';
import { IChatService } from 'src/app/modules/chat/domain/interfaces/chat-service.interface';
import { ConversationController } from 'src/app/modules/conversation/domain/controllers/conversation.controller';
import { IConversationService } from 'src/app/modules/conversation/domain/interfaces/conversation-service.interface';
import { IMessageService } from 'src/app/modules/conversation/domain/interfaces/message-service.interface';
import { IDocumentService } from 'src/app/modules/document/domain/interfaces/document-service.interface';
import { IDocumentUploadService } from 'src/app/modules/document/domain/interfaces/document-upload-service.interface';
import { tmpdir } from 'node:os';

const CONV = '0192f3a0-0000-7000-8000-0000000000c1';
const conversation = {
  id: CONV,
  title: 'Chat',
  createdAt: '2026-11-29T00:00:00.000Z',
};

describe('Business layer HTTP (e2e)', () => {
  let app: NestExpressApplication;
  const conversations = {
    createConversation: jest.fn().mockResolvedValue(conversation),
    getConversation: jest.fn(),
    listConversations: jest.fn().mockResolvedValue([conversation]),
    deleteConversation: jest.fn().mockResolvedValue(undefined),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ConversationController, ChatController],
      providers: [
        { provide: IConversationService, useValue: conversations },
        { provide: IMessageService, useValue: { listMessages: jest.fn() } },
        { provide: IDocumentService, useValue: {} },
        { provide: IDocumentUploadService, useValue: {} },
        { provide: IChatService, useValue: { answer: jest.fn() } },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupGlobals(app, {
      ...loadConfig({}),
      storageDir: tmpdir(),
      apiPrefix: 'rag',
    });
    await app.init();
  });

  afterAll(() => app.close());

  const http = () => request(app.getHttpServer());

  it('serves routes under /{API_PREFIX}/v1', async () => {
    await http().get('/rag/v1/conversations').expect(200, [conversation]);
    await http().get('/conversations').expect(404);
  });

  it('validates bodies with DTOs and returns one message', async () => {
    conversations.getConversation.mockResolvedValue(conversation);
    const res = await http()
      .post(`/rag/v1/conversations/${CONV}/messages`)
      .send({ content: '   ', attachmentIds: ['x'] })
      .expect(400);
    expect(res.body).toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('content is required') as string,
    });
    expect((res.body as { message: string }).message).toContain(
      'attachmentIds must be an array of UUIDs',
    );
  });

  it('rejects malformed ids before calling the service layer', async () => {
    await http().get('/rag/v1/conversations/not-a-uuid').expect(400);
  });

  it('maps a gRPC NOT_FOUND from the service layer to 404', async () => {
    // What ConversationService does with the service layer's error.
    conversations.getConversation.mockImplementation(() =>
      Promise.resolve().then(() =>
        handleGrpcError({
          code: status.NOT_FOUND,
          details: `conversation ${CONV} not found`,
        }),
      ),
    );
    const res = await http().get(`/rag/v1/conversations/${CONV}`).expect(404);
    expect((res.body as { message: string }).message).toBe(
      `conversation ${CONV} not found`,
    );
  });

  it('answers 204 to a delete', async () => {
    await http().delete(`/rag/v1/conversations/${CONV}`).expect(204);
    expect(conversations.deleteConversation).toHaveBeenCalledWith(CONV);
  });
});
