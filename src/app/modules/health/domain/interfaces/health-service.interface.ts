export interface HealthCheck {
  ok: boolean;
  detail?: string;
}

/**
 * One view of every dependency. `database`, `conversations`, `ollama`,
 * `ingestion` and `whisper` are the names the frontend's status dialog reads.
 */
export interface HealthReport {
  ok: boolean;
  database: HealthCheck;
  conversations: HealthCheck;
  ollama: HealthCheck;
  ingestion: HealthCheck;
  whisper: HealthCheck;
  /**
   * Optional: when off or down, answers fall back to the similarity and
   * keyword cutoffs, so it does not count towards `ok`.
   */
  reranker: HealthCheck & { enabled: boolean };
  models: {
    chat: string;
    embed: string;
    embedDim: number;
    whisper: string;
    numCtx: number;
  };
  rag: {
    chunkTokens: number;
    chunkOverlap: number;
    topK: number;
    minSimilarity: number;
    keywordKeep: number;
    rerankMinScore: number | null;
  };
}

export abstract class IHealthService {
  abstract check(): Promise<HealthReport>;
}
