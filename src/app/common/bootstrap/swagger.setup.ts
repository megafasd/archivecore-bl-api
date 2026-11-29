import { INestApplication, Logger } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { type AppConfig } from '../configs/app.config';

/** Swagger UI at /{API_PREFIX}/api and the spec at /{API_PREFIX}/api-json. */
export function setupSwagger(app: INestApplication, config: AppConfig) {
  if (!config.swaggerEnabled) return;
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle(config.appName)
      .setDescription(
        'Business layer of the RAG chatbot: uploads, ingestion progress, chat with citations.',
      )
      .setVersion('1')
      .build(),
  );
  SwaggerModule.setup(`${config.apiPrefix}/api`, app, document);
  Logger.log(`Swagger at /${config.apiPrefix}/api`, 'Swagger');
}
