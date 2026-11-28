import { Inject, Injectable, Logger } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { OllamaService } from '../ai/ollama.service';
import { APP_CONFIG, type AppConfig } from '../config';
import { Message, SearchHit } from '../generated/rag';
import { RagClient } from '../grpc/rag-client';
import { StorageService } from '../storage/storage.service';
import { countTokens } from '../tokens/tokens';
import {
  buildPrompt,
  ContextHit,
  HistoryTurn,
  NumberedHit,
} from './prompt-builder';

export const SYSTEM_PROMPT = `You are the assistant in a demo of retrieval-augmented generation (RAG).
Some questions arrive with numbered excerpts retrieved from the user's uploaded text, audio and video files.
- If the excerpts answer the question, answer from them and cite each fact inline with its number, like [1] or [2][3].
- If they are irrelevant or there are none, answer from general knowledge and do not mention the excerpts.
  If general knowledge cannot answer it (for example, a private name or code), say briefly that you don't know.
- Only cite numbers that appear in the current message's excerpts. With no excerpts, use no brackets at all.
- Audio and video excerpts are transcripts and visual descriptions with timestamps; mention the timestamp when it helps.
- Attached images are keyframes of the video excerpts, in excerpt order; read them for details the text may miss.
Answer in Markdown, concisely.`;

const CONDENSE_PROMPT = `Rewrite the user's latest message as one standalone search query that can be understood without the conversation.
Resolve pronouns and references using the conversation. Keep names, numbers and key terms. Output only the query.`;

/** Sent to the browser so the retrieval step is visible. */
export interface RetrievalView {
  query: string;
  threshold: number;
  hits: Array<{
    chunkId: string;
    documentId: string;
    filename: string;
    modality: string;
    content: string;
    startMs: number;
    endMs: number;
    similarity: number;
    vectorRank: number;
    textRank: number;
    rrfScore: number;
    tokenCount: number;
    hasFrame: boolean;
    /** Citation number when the chunk went into the prompt. */
    n: number | null;
    reason: 'used' | 'below-threshold' | 'over-budget';
  }>;
  estimatedPromptTokens: number;
  historyTurns: number;
}

/** Stored with each assistant message (messages.citations). */
export interface Citation {
  n: number;
  chunkId: string;
  documentId: string;
  filename: string;
  modality: string;
  startMs: number;
  endMs: number;
  similarity: number;
  snippet: string;
  hasFrame: boolean;
  /** True when the answer text actually references [n]. */
  cited: boolean;
}

export type ChatEvent =
  | { event: 'retrieval'; data: RetrievalView }
  | { event: 'token'; data: { text: string } }
  | {
      event: 'done';
      data: {
        message: ReturnType<typeof toMessageView>;
        usage: {
          promptTokens: number;
          completionTokens: number;
          estimatedPromptTokens: number;
        };
      };
    };

export function toMessageView(m: Message) {
  return {
    id: m.id,
    conversationId: m.conversationId,
    role: m.role,
    content: m.content,
    citations: JSON.parse(m.citationsJson || '[]') as Citation[],
    promptTokens: m.promptTokens,
    completionTokens: m.completionTokens,
    createdAt: m.createdAt,
  };
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly rag: RagClient,
    private readonly ollama: OllamaService,
    private readonly storage: StorageService,
  ) {}

  /**
   * The RAG loop for one user message:
   * condense -> embed -> hybrid search -> threshold -> budgeted prompt -> stream -> persist.
   */
  async *answer(
    conversationId: string,
    text: string,
    signal: AbortSignal,
  ): AsyncGenerator<ChatEvent> {
    const { messages: past } = await this.rag.conversations.listMessages({
      id: conversationId,
    });
    await this.rag.conversations.appendMessage({
      conversationId,
      role: 'user',
      content: text,
      citationsJson: '',
      promptTokens: 0,
      completionTokens: 0,
    });
    if (past.length === 0) {
      const title = text.replace(/\s+/g, ' ').trim().slice(0, 60);
      await this.rag.conversations.rename({ id: conversationId, title });
    }

    // Earlier answers lose their [n] markers: those numbers pointed at excerpts that
    // are not in this prompt, and small models otherwise keep copying the pattern.
    const history: HistoryTurn[] = past.map((m) => ({
      role: m.role as HistoryTurn['role'],
      content: m.content.replace(/\s?\[\d+\]/g, ''),
    }));

    // 1. A follow-up like "and what about the second one?" is useless as a search query.
    const query = history.length ? await this.condense(history, text) : text;

    // 2-3. Embed the query and run hybrid search over the library and this chat's attachments.
    const embedding = await this.ollama.embedQuery(query);
    const { hits } = await this.rag.chunks.search({
      embedding,
      queryText: query,
      conversationId,
      topK: this.config.topK,
    });

    // 4. Only use uploads when they are actually relevant.
    const relevant = hits.filter(
      (h) => h.similarity >= this.config.minSimilarity,
    );
    const prompt = buildPrompt({
      system: SYSTEM_PROMPT,
      history,
      hits: await this.withKeyframes(relevant.map(toContextHit)),
      question: text,
      budgetTokens: this.config.numCtx - this.config.answerReserveTokens,
      tokensPerImage: this.config.imageTokens,
      count: countTokens,
    });

    yield {
      event: 'retrieval',
      data: this.retrievalView(query, hits, prompt.used, prompt),
    };

    // 5. Stream the answer, then persist it with Ollama's real token counts.
    let answer = '';
    let usage = { promptTokens: 0, completionTokens: 0 };
    try {
      for await (const e of this.ollama.chatStream(prompt.messages, signal)) {
        if (e.type === 'token') {
          answer += e.text;
          yield { event: 'token', data: { text: e.text } };
        } else {
          usage = {
            promptTokens: e.promptTokens,
            completionTokens: e.completionTokens,
          };
        }
      }
    } catch (e) {
      if (!signal.aborted) throw e;
      this.logger.log('Client disconnected; saving the partial answer');
    }

    // Drop citation numbers that point at no excerpt (the model sometimes invents them).
    const valid = new Set(prompt.used.map((h) => h.n));
    answer = answer.replace(/\s?\[(\d+)\](?!\()/g, (m, n: string) =>
      valid.has(Number(n)) ? m : '',
    );
    const citations = prompt.used.map((h) => toCitation(h, answer));
    const saved = await this.rag.conversations.appendMessage({
      conversationId,
      role: 'assistant',
      content: answer,
      citationsJson: JSON.stringify(citations),
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
    });

    yield {
      event: 'done',
      data: {
        message: toMessageView(saved),
        usage: { ...usage, estimatedPromptTokens: prompt.estimatedTokens },
      },
    };
  }

  /**
   * Attaches the real keyframe of the best video hits, so the vision model sees
   * the frame and not only its caption. Capped, since each image costs context.
   */
  private async withKeyframes(hits: ContextHit[]): Promise<ContextHit[]> {
    let budget = this.config.maxPromptImages;
    const out: ContextHit[] = [];
    for (const h of hits) {
      if (!h.framePath || budget <= 0) {
        out.push(h);
        continue;
      }
      try {
        const image = await readFile(this.storage.fromRelative(h.framePath));
        out.push({ ...h, images: [image.toString('base64')] });
        budget--;
      } catch (e) {
        this.logger.warn(`keyframe ${h.framePath}: ${(e as Error).message}`);
        out.push(h);
      }
    }
    return out;
  }

  private async condense(
    history: HistoryTurn[],
    latest: string,
  ): Promise<string> {
    const transcript = history
      .slice(-6)
      .map(
        (t) =>
          `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content.slice(0, 500)}`,
      )
      .join('\n');
    try {
      const query = await this.ollama.complete(
        [
          { role: 'system', content: CONDENSE_PROMPT },
          {
            role: 'user',
            content: `Conversation:\n${transcript}\n\nLatest message: ${latest}`,
          },
        ],
        { maxTokens: 96, temperature: 0 },
      );
      return query.replace(/^["']|["']$/g, '') || latest;
    } catch (e) {
      this.logger.warn(
        `Query condensing failed, using the raw message: ${(e as Error).message}`,
      );
      return latest;
    }
  }

  private retrievalView(
    query: string,
    hits: SearchHit[],
    used: NumberedHit[],
    prompt: { estimatedTokens: number; historyTurns: number },
  ): RetrievalView {
    const nById = new Map(used.map((h) => [h.chunkId, h.n]));
    return {
      query,
      threshold: this.config.minSimilarity,
      estimatedPromptTokens: prompt.estimatedTokens,
      historyTurns: prompt.historyTurns,
      hits: hits.map((h) => {
        const c = h.chunk!;
        const n = nById.get(c.id) ?? null;
        return {
          chunkId: c.id,
          documentId: c.documentId,
          filename: h.filename,
          modality: h.modality,
          content: c.content,
          startMs: c.startMs,
          endMs: c.endMs,
          similarity: h.similarity,
          vectorRank: h.vectorRank,
          textRank: h.textRank,
          rrfScore: h.rrfScore,
          tokenCount: c.tokenCount,
          hasFrame: !!c.framePath,
          n,
          reason:
            n !== null
              ? 'used'
              : h.similarity < this.config.minSimilarity
                ? 'below-threshold'
                : 'over-budget',
        };
      }),
    };
  }
}

function toContextHit(h: SearchHit): ContextHit {
  const c = h.chunk!;
  return {
    chunkId: c.id,
    documentId: c.documentId,
    filename: h.filename,
    modality: h.modality,
    content: c.content,
    startMs: c.startMs,
    endMs: c.endMs,
    similarity: h.similarity,
    framePath: c.framePath || undefined,
  };
}

function toCitation(h: NumberedHit, answer: string): Citation {
  return {
    n: h.n,
    chunkId: h.chunkId,
    documentId: h.documentId,
    filename: h.filename,
    modality: h.modality,
    startMs: h.startMs,
    endMs: h.endMs,
    similarity: h.similarity,
    snippet: h.content.slice(0, 280),
    hasFrame: !!h.framePath,
    cited: new RegExp(`\\[${h.n}\\]`).test(answer),
  };
}
