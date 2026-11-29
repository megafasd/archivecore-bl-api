import {
  BadRequestException,
  ValidationError,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type AppConfig } from '../configs/app.config';

/** "a must be a string; b must not be empty": one message, as the frontend shows it. */
function flatten(errors: ValidationError[]): string[] {
  return errors.flatMap((e) => [
    ...Object.values(e.constraints ?? {}),
    ...flatten(e.children ?? []),
  ]);
}

/**
 * Cross-cutting HTTP setup:
 * - routes are /{API_PREFIX}/v1/<resource> (URI versioning, default version 1)
 * - CORS, JSON body limit, and DTO validation on every route
 */
export function setupGlobals(app: NestExpressApplication, config: AppConfig) {
  // Multer's disk storage needs its staging directory before the first upload.
  mkdirSync(join(config.storageDir, 'tmp'), { recursive: true });

  app.setGlobalPrefix(config.apiPrefix);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.enableCors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','),
    exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length'],
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      exceptionFactory: (errors) =>
        new BadRequestException(flatten(errors).join('; ')),
    }),
  );
  app.enableShutdownHooks();
}
