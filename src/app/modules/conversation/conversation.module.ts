import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { CONVERSATION_SERVICE_API_PACKAGE_NAME } from 'src/app/common-proto/messages/domain_conversation/conversation_service';
import { loadConfig } from 'src/app/common/configs/app.config';
import { grpcClientOptions } from 'src/app/common/configs/grpc-config';
import {
  CONVERSATION_GRPC_SERVICE,
  CONVERSATION_PROTO,
} from 'src/app/common/constants/grpc.constants';
import { DocumentModule } from '../document/document.module';
import { ConversationController } from './domain/controllers/conversation.controller';
import { IConversationService } from './domain/interfaces/conversation-service.interface';
import { IMessageService } from './domain/interfaces/message-service.interface';
import { ConversationService } from './domain/services/conversation.service';
import { MessageService } from './domain/services/message.service';

@Module({
  imports: [
    DocumentModule,
    ClientsModule.registerAsync([
      {
        name: CONVERSATION_GRPC_SERVICE,
        useFactory: () =>
          grpcClientOptions(
            CONVERSATION_GRPC_SERVICE,
            CONVERSATION_SERVICE_API_PACKAGE_NAME,
            CONVERSATION_PROTO,
            loadConfig().conversationUrl,
          ),
      },
    ]),
  ],
  controllers: [ConversationController],
  providers: [
    { provide: IConversationService, useClass: ConversationService },
    { provide: IMessageService, useClass: MessageService },
  ],
  exports: [IConversationService, IMessageService],
})
export class ConversationModule {}
