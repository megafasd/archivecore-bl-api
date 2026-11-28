import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { ClientGrpc, ClientProviderOptions } from '@nestjs/microservices';
import { Transport } from '@nestjs/microservices';
import { join } from 'node:path';
import { firstValueFrom, Observable } from 'rxjs';
import {
  CHAT_SERVICE_NAME,
  ChatServiceClient,
  HEALTH_SERVICE_NAME as CHAT_HEALTH,
  HealthServiceClient as ChatHealthClient,
  RAG_CHAT_V1_PACKAGE_NAME,
} from '@app/contracts/chat';
import {
  CONVERSATION_SERVICE_NAME,
  ConversationServiceClient,
  HEALTH_SERVICE_NAME as CONVERSATION_HEALTH,
  HealthServiceClient as ConversationHealthClient,
  RAG_CONVERSATION_V1_PACKAGE_NAME,
} from '@app/contracts/conversation';
import {
  CHUNK_SERVICE_NAME,
  ChunkServiceClient,
  DOCUMENT_SERVICE_NAME,
  DocumentServiceClient,
  HEALTH_SERVICE_NAME as KNOWLEDGE_HEALTH,
  HealthServiceClient as KnowledgeHealthClient,
  RAG_KNOWLEDGE_V1_PACKAGE_NAME,
} from '@app/contracts/knowledge';
import { loadConfig } from './config';

export const KNOWLEDGE_GRPC = 'KNOWLEDGE_GRPC';
export const CONVERSATION_GRPC = 'CONVERSATION_GRPC';
export const CHAT_GRPC = 'CHAT_GRPC';

/** Loader options must match ts-proto: camelCase fields, int64 as number. */
export const grpcLoader = {
  keepCase: false,
  longs: Number,
  enums: String,
  defaults: true,
};
export const GRPC_MAX_MESSAGE = 64 * 1024 * 1024;

function grpcClient(
  name: string,
  pkg: string,
  proto: string,
  url: string,
): ClientProviderOptions {
  return {
    name,
    transport: Transport.GRPC,
    options: {
      package: pkg,
      protoPath: join(process.cwd(), 'common-proto', 'proto', proto),
      url,
      loader: grpcLoader,
      maxReceiveMessageLength: GRPC_MAX_MESSAGE,
      maxSendMessageLength: GRPC_MAX_MESSAGE,
    },
  };
}

/** ClientsModule entries, read from the environment when the module is built. */
export const grpcClients = {
  knowledge: () =>
    grpcClient(
      KNOWLEDGE_GRPC,
      RAG_KNOWLEDGE_V1_PACKAGE_NAME,
      'knowledge.proto',
      loadConfig().knowledgeUrl,
    ),
  conversation: () =>
    grpcClient(
      CONVERSATION_GRPC,
      RAG_CONVERSATION_V1_PACKAGE_NAME,
      'conversation.proto',
      loadConfig().conversationUrl,
    ),
  chat: () =>
    grpcClient(
      CHAT_GRPC,
      RAG_CHAT_V1_PACKAGE_NAME,
      'chat.proto',
      loadConfig().chatUrl,
    ),
};

/** Turns each `(req) => Observable<T>` method of a generated gRPC client into `(req) => Promise<T>`. */
export type Promised<T> = {
  [K in keyof T]: T[K] extends (req: infer R) => Observable<infer O>
    ? (req: R) => Promise<O>
    : never;
};

function promised<T extends object>(client: T): Promised<T> {
  return new Proxy(client, {
    get: (target, method) => (req: unknown) =>
      firstValueFrom(
        (
          target as Record<string | symbol, (r: unknown) => Observable<unknown>>
        )[method](req),
      ),
  }) as unknown as Promised<T>;
}

/** knowledge-service: documents, chunks, search. The business layer's only path to that data. */
@Injectable()
export class KnowledgeClient implements OnModuleInit {
  health!: Promised<KnowledgeHealthClient>;
  documents!: Promised<DocumentServiceClient>;
  chunks!: Promised<ChunkServiceClient>;

  constructor(@Inject(KNOWLEDGE_GRPC) private readonly grpc: ClientGrpc) {}

  onModuleInit() {
    this.health = promised(
      this.grpc.getService<KnowledgeHealthClient>(KNOWLEDGE_HEALTH),
    );
    this.documents = promised(
      this.grpc.getService<DocumentServiceClient>(DOCUMENT_SERVICE_NAME),
    );
    this.chunks = promised(
      this.grpc.getService<ChunkServiceClient>(CHUNK_SERVICE_NAME),
    );
  }
}

/** conversation-service: chats and messages. */
@Injectable()
export class ConversationClient implements OnModuleInit {
  health!: Promised<ConversationHealthClient>;
  conversations!: Promised<ConversationServiceClient>;

  constructor(@Inject(CONVERSATION_GRPC) private readonly grpc: ClientGrpc) {}

  onModuleInit() {
    this.health = promised(
      this.grpc.getService<ConversationHealthClient>(CONVERSATION_HEALTH),
    );
    this.conversations = promised(
      this.grpc.getService<ConversationServiceClient>(
        CONVERSATION_SERVICE_NAME,
      ),
    );
  }
}

/** chat-service. `answer` stays an Observable: it is a server stream, and unsubscribing cancels it. */
@Injectable()
export class ChatClient implements OnModuleInit {
  health!: Promised<ChatHealthClient>;
  chat!: ChatServiceClient;

  constructor(@Inject(CHAT_GRPC) private readonly grpc: ClientGrpc) {}

  onModuleInit() {
    this.health = promised(this.grpc.getService<ChatHealthClient>(CHAT_HEALTH));
    this.chat = this.grpc.getService<ChatServiceClient>(CHAT_SERVICE_NAME);
  }
}
