import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { APP_FILTER } from '@nestjs/core';
import { CommonModule } from './common/common.module';
import { bullOptions } from './common/configs/redis-config';
import { GrpcExceptionFilter } from './common/filters/grpc-exception.filter';
import { ChatModule } from './modules/chat/chat.module';
import { ChunkModule } from './modules/chunk/chunk.module';
import { ConversationModule } from './modules/conversation/conversation.module';
import { DocumentModule } from './modules/document/document.module';
import { HealthModule } from './modules/health/health.module';
import { IngestionModule } from './modules/ingestion/ingestion.module';

@Module({
  imports: [
    CommonModule,
    BullModule.forRootAsync({ useFactory: bullOptions }),
    HealthModule,
    DocumentModule,
    ChunkModule,
    ConversationModule,
    ChatModule,
    IngestionModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: GrpcExceptionFilter }],
})
export class AppModule {}
