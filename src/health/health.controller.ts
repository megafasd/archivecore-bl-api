import { Controller, Get, Inject } from '@nestjs/common';
import { OllamaService } from '../ai/ollama.service';
import { APP_CONFIG, type AppConfig } from '../config';
import { RagClient } from '../grpc/rag-client';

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

/** Reports every dependency: Postgres (through the Service Layer), Ollama and Whisper. */
@Controller('health')
export class HealthController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly rag: RagClient,
    private readonly ollama: OllamaService,
  ) {}

  @Get()
  async check() {
    const [database, ollama, whisper] = await Promise.all([
      settle(async () => {
        const h = await this.rag.health.check({});
        if (!h.database) throw new Error('Service Layer cannot reach Postgres');
        return `pgvector ${h.pgvectorVersion}`;
      }),
      settle(async () => `ollama ${await this.ollama.version()}`),
      settle(async () => {
        const res = await fetch(`${this.config.whisperUrl}/health`, {
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return 'speaches';
      }),
    ]);
    return {
      ok: database.ok && ollama.ok && whisper.ok,
      database,
      ollama,
      whisper,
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
