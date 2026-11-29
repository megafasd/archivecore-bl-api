import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { INGEST_QUEUE } from 'src/app/common/constants/queue.constants';
import { AiModule } from '../ai/ai.module';
import { ChunkModule } from '../chunk/chunk.module';
import { DocumentModule } from '../document/document.module';
import { IngestionEventController } from './domain/controllers/ingestion-event.controller';
import { IIngestionPipelineService } from './domain/interfaces/ingestion-pipeline-service.interface';
import { IngestionProcessor } from './domain/processors/ingestion.processor';
import { IngestionPipelineService } from './domain/services/ingestion-pipeline.service';

/** Drains the BullMQ "ingest" queue (was the ingestion-worker app). */
@Module({
  imports: [
    AiModule,
    DocumentModule,
    ChunkModule,
    BullModule.registerQueue({ name: INGEST_QUEUE }),
  ],
  controllers: [IngestionEventController],
  providers: [
    {
      provide: IIngestionPipelineService,
      useClass: IngestionPipelineService,
    },
    IngestionProcessor,
  ],
})
export class IngestionModule {}
