import { Message } from 'src/app/common-proto/messages/domain_conversation/message/message_entities';
import { CreateMessageRequest } from 'src/app/common-proto/messages/domain_conversation/message/message_service';

/** Messages in the service layer's conversation domain. Failures surface as HttpExceptions. */
export abstract class IMessageService {
  abstract createMessage(payload: CreateMessageRequest): Promise<Message>;

  /** Every message of a conversation (all pages), oldest first. 404 for an unknown conversation. */
  abstract listMessages(conversationId: string): Promise<Message[]>;
}
