import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { ClientsModule } from '@nestjs/microservices';
import { OllamaService, WhisperService } from '@app/ai';
import {
  APP_CONFIG,
  EventBus,
  eventBusClient,
  grpcClients,
  INGEST_QUEUE,
  KnowledgeClient,
  loadConfig,
  bullOptions,
  StorageService,
} from '@app/common';
import { DocumentEventsController } from './document-events.controller';
import { IngestionPipeline } from './ingestion.pipeline';
import { IngestionProcessor } from './ingestion.processor';

/** ingestion-worker: no HTTP, no public port. Pulls jobs from Redis, writes to knowledge-service. */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ClientsModule.registerAsync([
      {
        name: grpcClients.knowledge().name,
        useFactory: () => grpcClients.knowledge(),
      },
      { name: eventBusClient().name, useFactory: () => eventBusClient() },
    ]),
    BullModule.forRootAsync({
      useFactory: bullOptions,
    }),
    BullModule.registerQueue({ name: INGEST_QUEUE }),
  ],
  controllers: [DocumentEventsController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    KnowledgeClient,
    OllamaService,
    WhisperService,
    StorageService,
    EventBus,
    IngestionPipeline,
    IngestionProcessor,
  ],
})
export class WorkerModule {}
