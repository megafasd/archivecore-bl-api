import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClientsModule } from '@nestjs/microservices';
import { OllamaService } from '@app/ai';
import {
  APP_CONFIG,
  ConversationClient,
  grpcClients,
  KnowledgeClient,
  loadConfig,
  StorageService,
} from '@app/common';
import { ChatController, HealthController } from './chat.controller';
import { ChatService } from './chat.service';

/** chat-service: the RAG loop, served over gRPC to api-gateway. */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ClientsModule.registerAsync([
      {
        name: grpcClients.knowledge().name,
        useFactory: () => grpcClients.knowledge(),
      },
      {
        name: grpcClients.conversation().name,
        useFactory: () => grpcClients.conversation(),
      },
    ]),
  ],
  controllers: [ChatController, HealthController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    KnowledgeClient,
    ConversationClient,
    OllamaService,
    StorageService,
    ChatService,
  ],
})
export class ChatModule {}
