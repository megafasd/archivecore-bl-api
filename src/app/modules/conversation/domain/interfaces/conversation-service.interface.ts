import { Conversation } from 'src/app/common-proto/messages/domain_conversation/conversation/conversation_entities';

/** Conversations in the service layer's conversation domain. Failures surface as HttpExceptions. */
export abstract class IConversationService {
  /** Empty title = "New chat". */
  abstract createConversation(title: string): Promise<Conversation>;

  /** 404 when it does not exist. */
  abstract getConversation(id: string): Promise<Conversation>;

  /** Every conversation (all pages), newest first. */
  abstract listConversations(): Promise<Conversation[]>;

  abstract renameConversation(id: string, title: string): Promise<Conversation>;

  /** The service layer publishes conversation.deleted; attachments and their files follow. */
  abstract deleteConversation(id: string): Promise<void>;
}
