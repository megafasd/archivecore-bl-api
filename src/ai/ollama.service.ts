import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** Base64-encoded images (no data: prefix), for vision-capable models. */
  images?: string[];
}

export type ChatStreamEvent =
  | { type: 'token'; text: string }
  | { type: 'done'; promptTokens: number; completionTokens: number };

interface OllamaChatChunk {
  message?: { content?: string };
  done: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

const EMBED_BATCH = 16;

/**
 * qwen3-embedding is instruction-aware: queries get a task prefix, documents are
 * embedded as-is. Asymmetric embedding like this measurably improves retrieval.
 */
const QUERY_INSTRUCTION =
  'Instruct: Given a question, retrieve passages from the uploaded files that answer it\nQuery: ';

/** Thin client for Ollama's HTTP API: embeddings, chat (streaming and not), vision. */
@Injectable()
export class OllamaService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OllamaService.name);

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Fail fast if the embedding model's output does not match the vector(N) column. */
  async onApplicationBootstrap() {
    for (let attempt = 1; ; attempt++) {
      try {
        const [vector] = await this.embedDocuments(['dimension check']);
        if (vector.length !== this.config.embedDim) {
          throw new Error(
            `${this.config.embedModel} returns ${vector.length}-dim vectors but EMBED_DIM is ${this.config.embedDim}`,
          );
        }
        this.logger.log(`${this.config.embedModel} -> ${vector.length} dims`);
        return;
      } catch (e) {
        const msg = (e as Error).message;
        if (msg.includes('EMBED_DIM') || attempt >= 10) throw e;
        this.logger.warn(`Ollama not ready (${msg}); retry ${attempt}/10`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  async version(): Promise<string> {
    const r = await this.request<{ version: string }>('/api/version');
    return r.version;
  }

  embedQuery(query: string): Promise<number[]> {
    return this.embed([QUERY_INSTRUCTION + query]).then((v) => v[0]);
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed(texts);
  }

  private async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const r = await this.request<{ embeddings: number[][] }>('/api/embed', {
        model: this.config.embedModel,
        input: texts.slice(i, i + EMBED_BATCH),
        keep_alive: this.config.keepAlive,
      });
      out.push(...r.embeddings);
    }
    return out;
  }

  /** One-shot completion with thinking off, for short utility prompts (query condensing, captions). */
  async complete(
    messages: ChatMessage[],
    options: { maxTokens?: number; temperature?: number } = {},
  ): Promise<string> {
    const r = await this.request<OllamaChatChunk>('/api/chat', {
      model: this.config.chatModel,
      messages,
      stream: false,
      think: false,
      keep_alive: this.config.keepAlive,
      options: {
        num_ctx: this.config.numCtx,
        num_predict: options.maxTokens ?? 256,
        temperature: options.temperature ?? 0.2,
      },
    });
    return (r.message?.content ?? '').trim();
  }

  /** Streams an answer. The final event carries Ollama's real token counts. */
  async *chatStream(
    messages: ChatMessage[],
    signal?: AbortSignal,
  ): AsyncGenerator<ChatStreamEvent> {
    const res = await fetch(`${this.config.ollamaUrl}/api/chat`, {
      method: 'POST',
      signal,
      body: JSON.stringify({
        model: this.config.chatModel,
        messages,
        stream: true,
        think: false,
        keep_alive: this.config.keepAlive,
        options: {
          num_ctx: this.config.numCtx,
          num_predict: this.config.answerReserveTokens,
        },
      }),
    });
    if (!res.ok || !res.body) {
      throw new Error(`Ollama chat failed: ${res.status} ${await res.text()}`);
    }

    const decoder = new TextDecoder();
    let buffer = '';
    for await (const bytes of res.body as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(bytes, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const chunk = JSON.parse(line) as OllamaChatChunk;
        if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
        if (chunk.message?.content)
          yield { type: 'token', text: chunk.message.content };
        if (chunk.done) {
          yield {
            type: 'done',
            promptTokens: chunk.prompt_eval_count ?? 0,
            completionTokens: chunk.eval_count ?? 0,
          };
        }
      }
    }
  }

  private async request<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.config.ollamaUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok)
      throw new Error(`Ollama ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  }
}
