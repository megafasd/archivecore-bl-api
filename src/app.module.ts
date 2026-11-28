import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { MulterModule } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { join } from 'node:path';
import { OllamaService } from './ai/ollama.service';
import { WhisperService } from './ai/whisper.service';
import { ChatService } from './chat/chat.service';
import { ConversationsController } from './chat/conversations.controller';
import { APP_CONFIG, type AppConfig, loadConfig } from './config';
import { DocumentsController } from './documents/documents.controller';
import { DocumentsService } from './documents/documents.service';
import { MediaController } from './documents/media.controller';
import { RAG_V1_PACKAGE_NAME } from './generated/rag';
import { GrpcExceptionFilter } from './grpc/grpc-exception.filter';
import { RAG_GRPC, RagClient } from './grpc/rag-client';
import { HealthController } from './health/health.controller';
import { IngestionEvents } from './ingestion/ingestion-events';
import { IngestionService } from './ingestion/ingestion.service';
import { StorageService } from './storage/storage.service';

const config = (): AppConfig => loadConfig(process.env);

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ClientsModule.registerAsync([
      {
        name: RAG_GRPC,
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            package: RAG_V1_PACKAGE_NAME,
            protoPath: join(__dirname, '..', 'proto', 'rag.proto'),
            url: config().serviceLayerUrl,
            loader: {
              keepCase: false,
              longs: Number,
              enums: String,
              defaults: true,
            },
            maxReceiveMessageLength: 64 * 1024 * 1024,
            maxSendMessageLength: 64 * 1024 * 1024,
          },
        }),
      },
    ]),
    MulterModule.registerAsync({
      useFactory: () => {
        const c = config();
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
  ],
  providers: [
    { provide: APP_CONFIG, useFactory: config },
    { provide: APP_FILTER, useClass: GrpcExceptionFilter },
    RagClient,
    OllamaService,
    WhisperService,
    StorageService,
    IngestionEvents,
    IngestionService,
    DocumentsService,
    ChatService,
  ],
})
export class AppModule {}
