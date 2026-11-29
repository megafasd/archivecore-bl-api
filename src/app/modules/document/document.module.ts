import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ClientsModule } from '@nestjs/microservices';
import { MulterModule } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { join } from 'node:path';
import { KNOWLEDGE_SERVICE_API_PACKAGE_NAME } from 'src/app/common-proto/messages/domain_knowledge/knowledge_service';
import { loadConfig } from 'src/app/common/configs/app.config';
import { grpcClientOptions } from 'src/app/common/configs/grpc-config';
import {
  KNOWLEDGE_GRPC_SERVICE,
  KNOWLEDGE_PROTO,
} from 'src/app/common/constants/grpc.constants';
import { INGEST_QUEUE } from 'src/app/common/constants/queue.constants';
import { ChunkModule } from '../chunk/chunk.module';
import { DocumentEventController } from './domain/controllers/document-event.controller';
import { DocumentMediaController } from './domain/controllers/document-media.controller';
import { DocumentController } from './domain/controllers/document.controller';
import { IDocumentProgressService } from './domain/interfaces/document-progress-service.interface';
import { IDocumentService } from './domain/interfaces/document-service.interface';
import { IDocumentUploadService } from './domain/interfaces/document-upload-service.interface';
import { DocumentProgressService } from './domain/services/document-progress.service';
import { DocumentUploadService } from './domain/services/document-upload.service';
import { DocumentService } from './domain/services/document.service';

@Module({
  imports: [
    ChunkModule,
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
    DocumentController,
    DocumentMediaController,
    DocumentEventController,
  ],
  providers: [
    { provide: IDocumentService, useClass: DocumentService },
    { provide: IDocumentUploadService, useClass: DocumentUploadService },
    { provide: IDocumentProgressService, useClass: DocumentProgressService },
  ],
  exports: [IDocumentService, IDocumentUploadService, MulterModule],
})
export class DocumentModule {}
