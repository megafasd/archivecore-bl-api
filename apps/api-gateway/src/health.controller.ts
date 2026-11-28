import { Controller, Get, Inject } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  APP_CONFIG,
  type AppConfig,
  ChatClient,
  ConversationClient,
  INGEST_QUEUE,
  KnowledgeClient,
} from '@app/common';

interface Check {
  ok: boolean;
  detail?: string;
}

const settle = async (fn: () => Promise<string>): Promise<Check> => {
  try {
    return { ok: true, detail: await fn() };
  } catch (e) {
    return {
      ok: false,
      detail: (e as { details?: string }).details ?? (e as Error).message,
    };
  }
};

/**
 * One view of every microservice and dependency. `database`, `ollama` and
 * `whisper` keep their original names, which the frontend's status dialog reads.
 */
@Controller('health')
export class HealthController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly knowledge: KnowledgeClient,
    private readonly conversation: ConversationClient,
    private readonly chat: ChatClient,
    @InjectQueue(INGEST_QUEUE) private readonly queue: Queue,
  ) {}

  @Get()
  async check() {
    const [database, conversations, chat, ingestion, whisper] =
      await Promise.all([
        settle(async () => {
          const h = await this.knowledge.health.check({});
          if (!h.database)
            throw new Error('knowledge-service cannot reach its database');
          return `knowledge-service, pgvector ${h.pgvectorVersion}`;
        }),
        settle(async () => {
          const h = await this.conversation.health.check({});
          if (!h.database)
            throw new Error('conversation-service cannot reach its database');
          return 'conversation-service';
        }),
        settle(async () => {
          const h = await this.chat.health.check({});
          if (!h.ollama) throw new Error('chat-service cannot reach Ollama');
          return `chat-service, ${h.chatModel}`;
        }),
        settle(async () => {
          const workers = await this.queue.getWorkers();
          if (workers.length === 0)
            throw new Error('no ingestion-worker connected');
          const counts = await this.queue.getJobCounts(
            'waiting',
            'active',
            'failed',
          );
          return `${workers.length} worker(s); ${counts.active} active, ${counts.waiting} waiting, ${counts.failed} failed`;
        }),
        settle(async () => {
          const res = await fetch(`${this.config.whisperUrl}/health`, {
            signal: AbortSignal.timeout(3000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return 'speaches';
        }),
      ]);
    const services = {
      database,
      conversations,
      ollama: chat,
      ingestion,
      whisper,
    };
    return {
      ok: Object.values(services).every((s) => s.ok),
      ...services,
      models: {
        chat: this.config.chatModel,
        embed: this.config.embedModel,
        embedDim: this.config.embedDim,
        whisper: this.config.whisperModel,
        numCtx: this.config.numCtx,
      },
      rag: {
        chunkTokens: this.config.chunkTokens,
        chunkOverlap: this.config.chunkOverlap,
        topK: this.config.topK,
        minSimilarity: this.config.minSimilarity,
      },
    };
  }
}
