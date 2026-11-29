import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { Conversation } from 'src/app/common-proto/messages/domain_conversation/conversation/conversation_entities';
import {
  CONVERSATION_SERVICE_NAME,
  ConversationServiceClient,
} from 'src/app/common-proto/messages/domain_conversation/conversation/conversation_service';
import { CONVERSATION_GRPC_SERVICE } from 'src/app/common/constants/grpc.constants';
import { collectAllPages, grpcCall } from 'src/app/common/utils/grpc-call.util';
import { IConversationService } from '../interfaces/conversation-service.interface';

@Injectable()
export class ConversationService
  extends IConversationService
  implements OnModuleInit
{
  private conversationServiceClient: ConversationServiceClient;

  constructor(
    @Inject(CONVERSATION_GRPC_SERVICE) private readonly clientGrpc: ClientGrpc,
  ) {
    super();
  }

  onModuleInit() {
    this.conversationServiceClient =
      this.clientGrpc.getService<ConversationServiceClient>(
        CONVERSATION_SERVICE_NAME,
      );
  }

  async createConversation(title: string): Promise<Conversation> {
    const { conversation } = await grpcCall(() =>
      this.conversationServiceClient.createConversation({ title }),
    );
    return conversation!;
  }

  async getConversation(id: string): Promise<Conversation> {
    const { conversation } = await grpcCall(() =>
      this.conversationServiceClient.getConversation({ id }),
    );
    return conversation!;
  }

  listConversations(): Promise<Conversation[]> {
    return collectAllPages((page, limit) =>
      grpcCall(() =>
        this.conversationServiceClient.listConversations({ page, limit }),
      ),
    );
  }

  async renameConversation(id: string, title: string): Promise<Conversation> {
    const { conversation } = await grpcCall(() =>
      this.conversationServiceClient.updateConversation({ id, title }),
    );
    return conversation!;
  }

  async deleteConversation(id: string): Promise<void> {
    await grpcCall(() =>
      this.conversationServiceClient.deleteConversation({ id }),
    );
  }
}
