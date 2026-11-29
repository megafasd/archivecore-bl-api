import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { KNOWLEDGE_SERVICE_API_PACKAGE_NAME } from 'src/app/common-proto/messages/domain_knowledge/knowledge_service';
import { loadConfig } from 'src/app/common/configs/app.config';
import { grpcClientOptions } from 'src/app/common/configs/grpc-config';
import {
  KNOWLEDGE_GRPC_SERVICE,
  KNOWLEDGE_PROTO,
} from 'src/app/common/constants/grpc.constants';
import { AiModule } from '../ai/ai.module';
import { ChunkFrameController } from './domain/controllers/chunk-frame.controller';
import { ChunkController } from './domain/controllers/chunk.controller';
import { IChunkService } from './domain/interfaces/chunk-service.interface';
import { ChunkService } from './domain/services/chunk.service';

@Module({
  imports: [
    AiModule,
    ClientsModule.registerAsync([
      {
        name: KNOWLEDGE_GRPC_SERVICE,
        useFactory: () =>
          grpcClientOptions(
            KNOWLEDGE_GRPC_SERVICE,
            KNOWLEDGE_SERVICE_API_PACKAGE_NAME,
            KNOWLEDGE_PROTO,
            loadConfig().knowledgeUrl,
          ),
      },
    ]),
  ],
  controllers: [ChunkController, ChunkFrameController],
  providers: [{ provide: IChunkService, useClass: ChunkService }],
  exports: [IChunkService],
})
export class ChunkModule {}
