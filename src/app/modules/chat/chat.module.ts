import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { ChunkModule } from '../chunk/chunk.module';
import { ConversationModule } from '../conversation/conversation.module';
import { DocumentModule } from '../document/document.module';
import { ChatController } from './domain/controllers/chat.controller';
import { OverrideController } from './domain/controllers/override.controller';
import { IChatService } from './domain/interfaces/chat-service.interface';
import { ChatService } from './domain/services/chat.service';

/** The RAG loop (was the chat-service app; now in-process, no gRPC). */
@Module({
  imports: [AiModule, DocumentModule, ChunkModule, ConversationModule],
  controllers: [ChatController, OverrideController],
  providers: [{ provide: IChatService, useClass: ChatService }],
  exports: [IChatService],
})
export class ChatModule {}
