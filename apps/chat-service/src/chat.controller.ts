import { Controller, Inject, Logger } from '@nestjs/common';
import { Observable } from 'rxjs';
import { OllamaService } from '@app/ai';
import { APP_CONFIG, type AppConfig } from '@app/common';
import {
  AnswerRequest,
  ChatEvent,
  ChatServiceController,
  ChatServiceControllerMethods,
  HealthReply,
  HealthServiceController,
  HealthServiceControllerMethods,
} from '@app/contracts/chat';
import { AnswerEvent, ChatService } from './chat.service';

function toGrpc(e: AnswerEvent): ChatEvent {
  switch (e.event) {
    case 'retrieval':
      return { retrievalJson: JSON.stringify(e.data) };
    case 'correction':
      return { correctionJson: JSON.stringify(e.data) };
    case 'token':
      return { token: e.data.text };
    case 'done':
      return { doneJson: JSON.stringify(e.data) };
  }
}

@Controller()
@ChatServiceControllerMethods()
export class ChatController implements ChatServiceController {
  private readonly logger = new Logger(ChatController.name);

  constructor(private readonly chat: ChatService) {}

  /**
   * Server-streaming RPC. Each step of the RAG loop is one message. When the
   * caller cancels (the browser closed), Nest unsubscribes and the teardown
   * aborts the Ollama request.
   */
  answer(req: AnswerRequest): Observable<ChatEvent> {
    return new Observable<ChatEvent>((subscriber) => {
      const abort = new AbortController();
      let finished = false;
      void (async () => {
        try {
          for await (const e of this.chat.answer(
            req.conversationId,
            req.content,
            abort.signal,
            req.attachmentIds ?? [],
          )) {
            if (subscriber.closed) break;
            subscriber.next(toGrpc(e));
          }
        } catch (err) {
          const message =
            (err as { details?: string }).details ??
            (err as Error).message ??
            'chat failed';
          this.logger.error(`answer failed: ${message}`);
          if (!subscriber.closed) subscriber.next({ error: message });
        }
        finished = true;
        subscriber.complete();
      })();
      return () => {
        if (!finished) {
          this.logger.log('caller cancelled; aborting generation');
          abort.abort();
        }
      };
    });
  }
}

@Controller()
@HealthServiceControllerMethods()
export class HealthController implements HealthServiceController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly ollama: OllamaService,
  ) {}

  async check(): Promise<HealthReply> {
    try {
      await this.ollama.version();
      return { ollama: true, chatModel: this.config.chatModel };
    } catch {
      return { ollama: false, chatModel: this.config.chatModel };
    }
  }
}
