import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/app/common/configs/app.config';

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
  /** With "logprobs": true, one entry per generated token. */
  logprobs?: { top_logprobs?: { token: string; logprob: number }[] }[];
  done: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

const EMBED_BATCH = 16;

export const SENTIMENTS = ['positive', 'neutral', 'negative', 'mixed'] as const;
export const EMOTIONS = [
  'none',
  'calm',
  'happy',
  'excited',
  'grateful',
  'confident',
  'frustrated',
  'angry',
  'sad',
  'worried',
  'confused',
  'surprised',
] as const;
export type Sentiment = (typeof SENTIMENTS)[number];
export type Emotion = (typeof EMOTIONS)[number];
export interface Tone {
  sentiment: Sentiment;
  emotion: Emotion;
}

const TONE_SCHEMA = {
  type: 'object',
  properties: {
    sentiment: { type: 'string', enum: SENTIMENTS },
    emotion: { type: 'string', enum: EMOTIONS },
  },
  required: ['sentiment', 'emotion'],
};

/**
 * The "Tone:" line for a chunk, or '' when the passage is unremarkable
 * (neutral with no emotion, or merely calm), so it adds nothing to the index.
 */
export function describeTone(tone: Tone): string {
  const quiet = tone.emotion === 'none' || tone.emotion === 'calm';
  if (tone.sentiment === 'neutral' && quiet) return '';
  return quiet
    ? `Tone: ${tone.sentiment}`
    : `Tone: ${tone.sentiment}, ${tone.emotion}`;
}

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
    options: {
      maxTokens?: number;
      temperature?: number;
      /** JSON schema the reply must follow (Ollama structured output). */
      format?: object;
    } = {},
  ): Promise<string> {
    const r = await this.request<OllamaChatChunk>('/api/chat', {
      model: this.config.chatModel,
      messages,
      stream: false,
      think: false,
      keep_alive: this.config.keepAlive,
      ...(options.format ? { format: options.format } : {}),
      options: {
        num_ctx: this.config.numCtx,
        num_predict: options.maxTokens ?? 256,
        temperature: options.temperature ?? 0.2,
      },
    });
    return (r.message?.content ?? '').trim();
  }

  /**
   * The first token's top candidates and their log probabilities, for a
   * one-word answer (Ollama 0.12.11+ returns logprobs). Empty when the
   * server returns none.
   */
  async firstTokenCandidates(
    prompt: string,
  ): Promise<{ token: string; logprob: number }[]> {
    const r = await this.request<OllamaChatChunk>('/api/chat', {
      model: this.config.chatModel,
      messages: [{ role: 'user', content: prompt }],
      stream: false,
      think: false,
      keep_alive: this.config.keepAlive,
      logprobs: true,
      top_logprobs: 5,
      options: { num_ctx: this.config.numCtx, num_predict: 1, temperature: 0 },
    });
    return r.logprobs?.[0]?.top_logprobs ?? [];
  }

  /**
   * Sentiment and dominant emotion of a passage, from its words alone (the
   * audio is not analysed). Structured output keeps the answer to the enums.
   */
  async tone(text: string): Promise<Tone> {
    const reply = await this.complete(
      [
        {
          role: 'system',
          content:
            'Classify the tone of a transcribed passage. Judge only what the words express. ' +
            'Use "neutral" and "none" unless the feeling is clear.',
        },
        { role: 'user', content: text.slice(0, 4000) },
      ],
      { maxTokens: 40, temperature: 0, format: TONE_SCHEMA },
    );
    const parsed = JSON.parse(reply) as Partial<Tone>;
    return {
      sentiment: SENTIMENTS.includes(parsed.sentiment as Sentiment)
        ? (parsed.sentiment as Sentiment)
        : 'neutral',
      emotion: EMOTIONS.includes(parsed.emotion as Emotion)
        ? (parsed.emotion as Emotion)
        : 'none',
    };
  }

  /**
   * Describes one video keyframe for the search index. The prompt asks for
   * on-screen text verbatim, because slides and UI text are often never spoken,
   * and passes nearby narration so the description can name what is shown.
   */
  caption(imageBase64: string, narration: string): Promise<string> {
    const context = narration.trim()
      ? `\n\nNarration around this moment, for context only:\n"${narration.trim().slice(0, 1200)}"`
      : '';
    return this.complete(
      [
        {
          role: 'user',
          content: describePrompt('video frame') + context,
          images: [imageBase64],
        },
      ],
      { maxTokens: 320, temperature: 0.1 },
    );
  }

  /**
   * Describes a shared image (screenshot, photo, slide) for the search index,
   * with its text transcribed. A longer reply than a keyframe's: the image is
   * the whole item, not one moment of a recording.
   */
  describeImage(imageBase64: string): Promise<string> {
    return this.complete(
      [
        {
          role: 'user',
          content: describePrompt('image'),
          images: [imageBase64],
        },
      ],
      { maxTokens: 640, temperature: 0.1 },
    );
  }

  /**
   * OCR for a scanned page (a PDF page with no text layer): its text,
   * transcribed in reading order. A page with no text is described instead.
   */
  readPage(imageBase64: string): Promise<string> {
    return this.complete(
      [
        {
          role: 'user',
          content:
            'Transcribe all the text on this page exactly, in reading order. ' +
            'Keep headings, list items and table rows on their own lines; separate table cells with " | ". ' +
            'Do not summarize, translate or add anything. ' +
            'If the page has no text, write one sentence describing it instead.',
          images: [imageBase64],
        },
      ],
      { maxTokens: 1500, temperature: 0 },
    );
  }

  /**
   * Streams an answer. The final event carries Ollama's real token counts.
   * Gives up when Ollama sends nothing for ollamaStreamIdleMs (including
   * before the first token), so a stuck model cannot hang the chat.
   */
  async *chatStream(
    messages: ChatMessage[],
    signal?: AbortSignal,
  ): AsyncGenerator<ChatStreamEvent> {
    const idleMs = this.config.ollamaStreamIdleMs;
    const idle = new AbortController();
    let timer = setTimeout(() => idle.abort(), idleMs);
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), idleMs);
    };
    const combined = signal
      ? AbortSignal.any([signal, idle.signal])
      : idle.signal;
    const stalled = (e: unknown) =>
      idle.signal.aborted && !signal?.aborted
        ? new Error(`Ollama sent nothing for ${idleMs / 1000} s; gave up`)
        : e;

    try {
      const res = await fetch(`${this.config.ollamaUrl}/api/chat`, {
        method: 'POST',
        signal: combined,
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
        throw new Error(
          `Ollama chat failed: ${res.status} ${await res.text()}`,
        );
      }

      const decoder = new TextDecoder();
      let buffer = '';
      for await (const bytes of res.body as AsyncIterable<Uint8Array>) {
        touch();
        buffer += decoder.decode(bytes, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          yield* parseChatLine(line);
        }
      }
      // A last line without a trailing newline.
      yield* parseChatLine(buffer + decoder.decode());
    } catch (e) {
      throw stalled(e);
    } finally {
      clearTimeout(timer);
    }
  }

  private async request<T>(path: string, body?: unknown): Promise<T> {
    const timeoutMs = this.config.ollamaTimeoutMs;
    let res: Response;
    try {
      res = await fetch(`${this.config.ollamaUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if ((e as Error).name === 'TimeoutError')
        throw new Error(`Ollama ${path}: no reply in ${timeoutMs / 1000} s`);
      throw e;
    }
    if (!res.ok)
      throw new Error(`Ollama ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  }
}

/**
 * The vision prompt for indexing a picture. It asks for on-screen text
 * verbatim, because slides and UI text are often never spoken or written
 * anywhere else.
 */
function describePrompt(what: 'video frame' | 'image'): string {
  return (
    `Describe this ${what} for a search index in 2-4 sentences: setting, people, objects and actions. ` +
    'Then write "Text on screen:" followed by every piece of visible text transcribed exactly ' +
    '(slide titles, bullet points, numbers, code, UI labels), or "none".'
  );
}

/** One NDJSON line of /api/chat as stream events (none for a blank line). */
export function* parseChatLine(raw: string): Generator<ChatStreamEvent> {
  const line = raw.trim();
  if (!line) return;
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
