import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ClientsModule } from '@nestjs/microservices';
import { HEALTHCHECK_PACKAGE_NAME } from 'src/app/common-proto/messages/health/grpc-health-check';
import { loadConfig } from 'src/app/common/configs/app.config';
import { grpcClientOptions } from 'src/app/common/configs/grpc-config';
import {
  CONVERSATION_HEALTH_GRPC_SERVICE,
  HEALTH_PROTO,
  KNOWLEDGE_HEALTH_GRPC_SERVICE,
} from 'src/app/common/constants/grpc.constants';
import { INGEST_QUEUE } from 'src/app/common/constants/queue.constants';
import { AiModule } from '../ai/ai.module';
import { HealthController } from './domain/controllers/health.controller';
import { IHealthService } from './domain/interfaces/health-service.interface';
import { HealthService } from './domain/services/health.service';

@Module({
  imports: [
    AiModule,
    BullModule.registerQueue({ name: INGEST_QUEUE }),
    ClientsModule.registerAsync([
      {
        name: KNOWLEDGE_HEALTH_GRPC_SERVICE,
        useFactory: () =>
          grpcClientOptions(
            KNOWLEDGE_HEALTH_GRPC_SERVICE,
            HEALTHCHECK_PACKAGE_NAME,
            HEALTH_PROTO,
            loadConfig().knowledgeUrl,
          ),
      },
      {
        name: CONVERSATION_HEALTH_GRPC_SERVICE,
        useFactory: () =>
          grpcClientOptions(
            CONVERSATION_HEALTH_GRPC_SERVICE,
            HEALTHCHECK_PACKAGE_NAME,
            HEALTH_PROTO,
            loadConfig().conversationUrl,
          ),
      },
    ]),
  ],
  controllers: [HealthController],
  providers: [{ provide: IHealthService, useClass: HealthService }],
})
export class HealthModule {}
