import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Transport } from '@nestjs/microservices';
import { NestExpressApplication } from '@nestjs/platform-express';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, redisConnection } from '@app/common';
import { GatewayModule } from './gateway.module';

/**
 * api-gateway: HTTP + SSE for the browser. Routes to knowledge-, conversation-
 * and chat-service over gRPC, queues ingestion jobs, and listens on the Redis
 * event bus for progress and deletions.
 */
async function bootstrap() {
  const config = loadConfig();
  // Multer's disk storage needs its staging directory before the first upload.
  mkdirSync(join(config.storageDir, 'tmp'), { recursive: true });

  const app = await NestFactory.create<NestExpressApplication>(GatewayModule);
  app.connectMicroservice({
    transport: Transport.REDIS,
    options: redisConnection(),
  });
  app.enableCors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','),
    exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length'],
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.enableShutdownHooks();
  await app.startAllMicroservices();
  await app.listen(config.port, '0.0.0.0');
  Logger.log(`HTTP on :${config.port}, events on Redis`, 'api-gateway');
}

void bootstrap();
