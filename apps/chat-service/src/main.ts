import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { join } from 'node:path';
import { GRPC_MAX_MESSAGE, grpcLoader, loadConfig } from '@app/common';
import { RAG_CHAT_V1_PACKAGE_NAME } from '@app/contracts/chat';
import { ChatModule } from './chat.module';

/**
 * chat-service: condense, embed, hybrid search (knowledge-service), budgeted
 * prompt, stream from Ollama, persist (conversation-service). gRPC only.
 */
async function bootstrap() {
  const port = loadConfig().chatGrpcPort;
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    ChatModule,
    {
      transport: Transport.GRPC,
      options: {
        package: RAG_CHAT_V1_PACKAGE_NAME,
        protoPath: join(process.cwd(), 'common-proto', 'proto', 'chat.proto'),
        url: `0.0.0.0:${port}`,
        loader: grpcLoader,
        maxReceiveMessageLength: GRPC_MAX_MESSAGE,
        maxSendMessageLength: GRPC_MAX_MESSAGE,
      },
    },
  );
  app.enableShutdownHooks();
  await app.listen();
  Logger.log(`gRPC on :${port}`, 'chat-service');
}

void bootstrap();
