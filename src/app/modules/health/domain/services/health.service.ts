import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { ClientGrpc } from '@nestjs/microservices';
import { Queue } from 'bullmq';
import { firstValueFrom } from 'rxjs';
import {
  HEALTH_CHECK_SERVICE_NAME,
  HealthCheckResponse_ServingStatus,
  HealthCheckServiceClient,
} from 'src/app/common-proto/messages/health/grpc-health-check';
import { APP_CONFIG, type AppConfig } from 'src/app/common/configs/app.config';
import {
  CONVERSATION_HEALTH_GRPC_SERVICE,
  KNOWLEDGE_HEALTH_GRPC_SERVICE,
} from 'src/app/common/constants/grpc.constants';
import { INGEST_QUEUE } from 'src/app/common/constants/queue.constants';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { RerankerService } from 'src/app/modules/ai/domain/services/reranker.service';
import {
  HealthCheck,
  HealthReport,
  IHealthService,
} from '../interfaces/health-service.interface';

const settle = async (fn: () => Promise<string>): Promise<HealthCheck> => {
  try {
    return { ok: true, detail: await fn() };
  } catch (e) {
    return {
      ok: false,
      detail: (e as { details?: string }).details ?? (e as Error).message,
    };
  }
};

/** The loader decodes enums as names; ts-proto types them as numbers. */
const isServing = (status: unknown) =>
  status === 'SERVING' || status === HealthCheckResponse_ServingStatus.SERVING;

@Injectable()
export class HealthService extends IHealthService implements OnModuleInit {
  private knowledgeHealth: HealthCheckServiceClient;
  private conversationHealth: HealthCheckServiceClient;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(KNOWLEDGE_HEALTH_GRPC_SERVICE)
    private readonly knowledgeGrpc: ClientGrpc,
    @Inject(CONVERSATION_HEALTH_GRPC_SERVICE)
    private readonly conversationGrpc: ClientGrpc,
    private readonly ollama: OllamaService,
    private readonly reranker: RerankerService,
    @InjectQueue(INGEST_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  onModuleInit() {
    this.knowledgeHealth =
      this.knowledgeGrpc.getService<HealthCheckServiceClient>(
        HEALTH_CHECK_SERVICE_NAME,
      );
    this.conversationHealth =
      this.conversationGrpc.getService<HealthCheckServiceClient>(
        HEALTH_CHECK_SERVICE_NAME,
      );
  }

  async check(): Promise<HealthReport> {
    const c = this.config;
    const [database, conversations, ollama, ingestion, whisper] =
      await Promise.all([
        settle(async () => {
          const h = await firstValueFrom(
            this.knowledgeHealth.check({ service: 'knowledge' }),
          );
          if (!isServing(h.status))
            throw new Error('service layer cannot reach its database');
          return `service layer (knowledge) at ${c.knowledgeUrl}`;
        }),
        settle(async () => {
          const h = await firstValueFrom(
            this.conversationHealth.check({ service: 'conversation' }),
          );
          if (!isServing(h.status))
            throw new Error('service layer cannot reach its database');
          return `service layer (conversation) at ${c.conversationUrl}`;
        }),
        settle(async () => {
          await this.ollama.version();
          return c.chatModel;
        }),
        settle(async () => {
          const workers = await this.queue.getWorkers();
          if (workers.length === 0)
            throw new Error('no ingestion worker connected');
          const counts = await this.queue.getJobCounts(
            'waiting',
            'active',
            'failed',
          );
          return `${workers.length} worker(s); ${counts.active} active, ${counts.waiting} waiting, ${counts.failed} failed`;
        }),
        settle(async () => {
          const res = await fetch(`${c.whisperUrl}/health`, {
            signal: AbortSignal.timeout(3000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return 'speaches';
        }),
      ]);
    const services = { database, conversations, ollama, ingestion, whisper };
    const reranker = !this.reranker.enabled
      ? {
          enabled: false,
          ok: true,
          detail: 'off (similarity and keyword cutoffs)',
        }
      : (await this.reranker.ping())
        ? { enabled: true, ok: true, detail: c.rerankUrl }
        : {
            enabled: true,
            ok: false,
            detail: `${c.rerankUrl} not answering; using the similarity and keyword cutoffs`,
          };
    return {
      ok: Object.values(services).every((s) => s.ok),
      ...services,
      reranker,
      models: {
        chat: c.chatModel,
        embed: c.embedModel,
        embedDim: c.embedDim,
        whisper: c.whisperModel,
        numCtx: c.numCtx,
      },
      rag: {
        chunkTokens: c.chunkTokens,
        chunkOverlap: c.chunkOverlap,
        topK: c.topK,
        minSimilarity: c.minSimilarity,
        keywordKeep: c.keywordKeep,
        rerankMinScore: this.reranker.enabled ? c.rerankMinScore : null,
      },
    };
  }
}
