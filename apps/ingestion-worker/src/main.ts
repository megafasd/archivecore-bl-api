import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { redisConnection } from '@app/common';
import { WorkerModule } from './worker.module';

/**
 * ingestion-worker: drains the BullMQ "ingest" queue (ffmpeg, Whisper, vision
 * captions, embeddings) and listens for document.deleted to cancel work.
 */
async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    WorkerModule,
    {
      transport: Transport.REDIS,
      options: redisConnection(),
    },
  );
  app.enableShutdownHooks();
  await app.listen();
  Logger.log('consuming the ingest queue', 'ingestion-worker');
}

void bootstrap();
