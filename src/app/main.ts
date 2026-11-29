import './tracing';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { setupGlobals } from './common/bootstrap/globals.setup';
import { setupMicroservices } from './common/bootstrap/microservices.setup';
import { setupSwagger } from './common/bootstrap/swagger.setup';
import { loadConfig } from './common/configs/app.config';

/**
 * business-layer: HTTP + SSE for the browser. Calls the service layer over
 * gRPC, runs the RAG chat loop, drains the BullMQ ingestion queue, and listens
 * on the Redis event bus for progress and deletions.
 */
async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  setupGlobals(app, config);
  setupSwagger(app, config);
  await setupMicroservices(app);
  await app.listen(config.port, '0.0.0.0');
  Logger.log(
    `HTTP on :${config.port}/${config.apiPrefix}/v1, events on Redis`,
    'business-layer',
  );
}

void bootstrap();
