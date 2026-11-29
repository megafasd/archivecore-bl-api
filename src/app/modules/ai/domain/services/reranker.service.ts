import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/app/common/configs/app.config';

interface TeiRerankItem {
  index: number;
  score: number;
}

/**
 * Cross-encoder reranking through Hugging Face text-embeddings-inference
 * (`POST /rerank`, e.g. cross-encoder/ms-marco-MiniLM-L-12-v2). A cross-encoder reads the
 * question and each passage together, so its score separates relevant from
 * merely similar passages far better than cosine similarity does.
 *
 * Optional: when RERANK_ENABLED is off, or the server is down or slow, this
 * returns null and the chat falls back to the similarity and keyword cutoffs.
 */
@Injectable()
export class RerankerService {
  private readonly logger = new Logger(RerankerService.name);

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get enabled(): boolean {
    return this.config.rerankEnabled;
  }

  /** One score (0..1) per text, in input order; null when unavailable. */
  async rerank(query: string, texts: string[]): Promise<number[] | null> {
    if (!this.enabled || texts.length === 0) return null;
    const started = Date.now();
    try {
      const res = await fetch(`${this.config.rerankUrl}/rerank`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query,
          texts,
          truncate: true,
          raw_scores: false,
        }),
        signal: AbortSignal.timeout(this.config.rerankTimeoutMs),
      });
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      const items = (await res.json()) as TeiRerankItem[];
      const scores = new Array<number>(texts.length).fill(0);
      for (const it of items) {
        if (it.index >= 0 && it.index < texts.length)
          scores[it.index] = it.score;
      }
      this.logger.log(`reranked ${texts.length} in ${Date.now() - started} ms`);
      return scores;
    } catch (e) {
      this.logger.warn(
        `reranker unavailable, using the similarity cutoffs: ${(e as Error).message}`,
      );
      return null;
    }
  }

  /** For the health check: the server answers (TEI exposes GET /health). */
  async ping(): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      const res = await fetch(`${this.config.rerankUrl}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
