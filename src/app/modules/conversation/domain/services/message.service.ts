import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { Message } from 'src/app/common-proto/messages/domain_conversation/message/message_entities';
import {
  CreateMessageRequest,
  MESSAGE_SERVICE_NAME,
  MessageServiceClient,
} from 'src/app/common-proto/messages/domain_conversation/message/message_service';
import { CONVERSATION_GRPC_SERVICE } from 'src/app/common/constants/grpc.constants';
import { collectAllPages, grpcCall } from 'src/app/common/utils/grpc-call.util';
import { IMessageService } from '../interfaces/message-service.interface';

@Injectable()
export class MessageService extends IMessageService implements OnModuleInit {
  private messageServiceClient: MessageServiceClient;

  constructor(
    @Inject(CONVERSATION_GRPC_SERVICE) private readonly clientGrpc: ClientGrpc,
  ) {
    super();
  }

  onModuleInit() {
    this.messageServiceClient =
      this.clientGrpc.getService<MessageServiceClient>(MESSAGE_SERVICE_NAME);
  }

  async createMessage(payload: CreateMessageRequest): Promise<Message> {
    const { message } = await grpcCall(() =>
      this.messageServiceClient.createMessage(payload),
    );
    return message!;
  }

  listMessages(conversationId: string): Promise<Message[]> {
    return collectAllPages((page, limit) =>
      grpcCall(() =>
        this.messageServiceClient.listMessages({ conversationId, page, limit }),
      ),
    );
  }
}
