import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import { ClientsModule } from '@nestjs/microservices';
import { MulterModule } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { join } from 'node:path';
import {
  APP_CONFIG,
  ChatClient,
  ConversationClient,
  grpcClients,
  GrpcExceptionFilter,
  INGEST_QUEUE,
  KnowledgeClient,
  loadConfig,
  bullOptions,
  StorageService,
} from '@app/common';
import { OllamaService } from '@app/ai';
import { ChunksController } from './chunks.controller';
import { ConversationsController } from './conversations.controller';
import { DocumentEventsController } from './document-events.controller';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { HealthController } from './health.controller';
import { MediaController } from './media.controller';
import { ProgressService } from './progress.service';

/** api-gateway: the only public entry point. Stateless apart from the shared file volume. */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ClientsModule.registerAsync([
      {
        name: grpcClients.knowledge().name,
        useFactory: () => grpcClients.knowledge(),
      },
      {
        name: grpcClients.conversation().name,
        useFactory: () => grpcClients.conversation(),
      },
      { name: grpcClients.chat().name, useFactory: () => grpcClients.chat() },
    ]),
    BullModule.forRootAsync({
      useFactory: bullOptions,
    }),
    BullModule.registerQueue({ name: INGEST_QUEUE }),
    MulterModule.registerAsync({
      useFactory: () => {
        const c = loadConfig();
        return {
          storage: diskStorage({ destination: join(c.storageDir, 'tmp') }),
          limits: { fileSize: c.maxUploadBytes, files: 1 },
        };
      },
    }),
  ],
  controllers: [
    HealthController,
    DocumentsController,
    MediaController,
    ConversationsController,
    DocumentEventsController,
    ChunksController,
  ],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    { provide: APP_FILTER, useClass: GrpcExceptionFilter },
    KnowledgeClient,
    ConversationClient,
    ChatClient,
    StorageService,
    ProgressService,
    DocumentsService,
    // Re-embeds chunks the user corrects (PATCH /chunks/:id).
    OllamaService,
  ],
})
export class GatewayModule {}
