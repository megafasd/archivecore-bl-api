import { resolve } from 'node:path';

/** All runtime settings, read once from the environment. Model names are never hard-coded elsewhere. */
export interface AppConfig {
  appName: string;
  port: number;
  /** Global route prefix: routes are /{apiPrefix}/v1/... */
  apiPrefix: string;
  corsOrigin: string;
  /** Swagger UI at /{apiPrefix}/api unless false. */
  swaggerEnabled: boolean;
  /** gRPC addresses of the service layer's domains (the same host today). */
  knowledgeUrl: string;
  conversationUrl: string;
  redisHost: string;
  redisPort: number;
  storageDir: string;
  maxUploadBytes: number;

  ollamaUrl: string;
  embedModel: string;
  embedDim: number;
  chatModel: string;
  numCtx: number;
  /** How long Ollama keeps a model in VRAM after a call. Short, so Whisper and the vision model do not overlap. */
  keepAlive: string;

  whisperUrl: string;
  whisperModel: string;
  /** Names and jargon Whisper should spell right (sent as prompt and hotwords). */
  whisperPrompt: string;
  /** Drop segments Whisper invented over noise (looping, repeated, or timed after the end). */
  whisperFilterHallucinations: boolean;

  /** Add "Delivery:" lines (rate, pauses, loudness) to audio/video chunks. */
  /** Chunks whose transcript confidence is below this get a "Transcript: low confidence" line; 0 turns it off. */
  whisperLowConfidence: number;
  deliveryEnabled: boolean;
  /** Add "Tone:" lines (sentiment from the transcript) to audio/video chunks. */
  sentimentEnabled: boolean;

  chunkTokens: number;
  chunkOverlap: number;
  /** Longest span of audio/video one chunk may cover, so timestamp citations stay precise. */
  mediaWindowMs: number;
  sceneThreshold: number;
  maxKeyframes: number;
  /** Estimated context cost of one keyframe in the vision model. */
  imageTokens: number;
  /** Scanned PDF pages read by the vision model (OCR) per document, at most. */
  ocrMaxPages: number;
  /** Keyframes sent with one prompt, at most. */
  maxPromptImages: number;
  topK: number;
  minSimilarity: number;
  answerReserveTokens: number;
  /**
   * Share of the prompt budget held back because token counts are estimated
   * with a GPT tokenizer, not the chat model's own: an under-count would make
   * Ollama silently cut the start of the prompt.
   */
  tokenSafetyMargin: number;
  /** Follow-up suggestions after an answer (one extra model call per content answer). */
  suggestionsEnabled: boolean;
  /**
   * Without reranker scores, a hit below minSimilarity is still kept when it
   * is among the best this many full-text matches (exact names and codes).
   */
  keywordKeep: number;

  /** Cross-encoder reranking (Hugging Face TEI /rerank); off falls back to the cutoffs. */
  rerankEnabled: boolean;
  rerankUrl: string;
  /** Reranker score (0..1) a hit needs, unless it is from a file the user pointed at. */
  rerankMinScore: number;
  /** Candidates fetched for the reranker to choose topK from. */
  rerankCandidates: number;

  /** Per-request timeouts, so one stuck call cannot block the ingest queue or a chat. */
  ollamaTimeoutMs: number;
  /** Longest silence between streamed answer tokens. */
  ollamaStreamIdleMs: number;
  whisperTimeoutMs: number;
  ffmpegTimeoutMs: number;
  rerankTimeoutMs: number;
}

const num = (v: string | undefined, fallback: number) =>
  v === undefined || v === '' ? fallback : Number(v);

const flag = (v: string | undefined, fallback: boolean) =>
  v === undefined || v === ''
    ? fallback
    : !/^(false|0|no|off)$/i.test(v.trim());

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    appName: env.APP_NAME ?? 'archivecore-bl-api',
    port: num(env.PORT, 3000),
    apiPrefix: (env.API_PREFIX ?? 'rag').replace(/^\/+|\/+$/g, ''),
    corsOrigin: env.CORS_ORIGIN ?? '*',
    swaggerEnabled: flag(env.SWAGGER_ENABLED, true),
    knowledgeUrl: env.KNOWLEDGE_SERVICE_URL ?? 'localhost:50051',
    conversationUrl: env.CONVERSATION_SERVICE_URL ?? 'localhost:50051',
    redisHost: env.REDIS_HOST ?? 'localhost',
    redisPort: num(env.REDIS_PORT, 6379),
    storageDir: resolve(env.STORAGE_DIR ?? './storage'),
    maxUploadBytes: num(env.MAX_UPLOAD_MB, 500) * 1024 * 1024,

    ollamaUrl: (env.OLLAMA_URL ?? 'http://localhost:11434').replace(/\/$/, ''),
    embedModel: env.EMBED_MODEL ?? 'qwen3-embedding:0.6b',
    embedDim: num(env.EMBED_DIM, 1024),
    chatModel: env.CHAT_MODEL ?? 'qwen3.5:4b',
    numCtx: num(env.OLLAMA_NUM_CTX, 8192),
    keepAlive: env.OLLAMA_KEEP_ALIVE ?? '2m',

    whisperUrl: (env.WHISPER_URL ?? 'http://localhost:8000').replace(/\/$/, ''),
    whisperModel:
      env.WHISPER_MODEL ?? 'deepdml/faster-whisper-large-v3-turbo-ct2',
    whisperPrompt: (env.WHISPER_PROMPT ?? '').trim(),
    whisperFilterHallucinations: flag(env.WHISPER_FILTER_HALLUCINATIONS, true),

    whisperLowConfidence: num(env.WHISPER_LOW_CONFIDENCE, 0.7),
    deliveryEnabled: flag(env.DELIVERY_ENABLED, true),
    sentimentEnabled: flag(env.SENTIMENT_ENABLED, true),

    chunkTokens: num(env.CHUNK_TOKENS, 400),
    chunkOverlap: num(env.CHUNK_OVERLAP, 60),
    mediaWindowMs: num(env.MEDIA_WINDOW_SECONDS, 30) * 1000,
    sceneThreshold: num(env.VIDEO_SCENE_THRESHOLD, 0.3),
    maxKeyframes: num(env.VIDEO_MAX_KEYFRAMES, 40),
    imageTokens: num(env.IMAGE_TOKENS, 400),
    ocrMaxPages: num(env.OCR_MAX_PAGES, 100),
    maxPromptImages: num(env.MAX_PROMPT_IMAGES, 3),
    topK: num(env.RAG_TOP_K, 6),
    minSimilarity: num(env.RAG_MIN_SIMILARITY, 0.45),
    answerReserveTokens: num(env.ANSWER_RESERVE_TOKENS, 1024),
    tokenSafetyMargin: num(env.TOKEN_SAFETY_MARGIN, 0.12),
    suggestionsEnabled: flag(env.SUGGESTIONS_ENABLED, true),
    keywordKeep: num(env.RAG_KEYWORD_KEEP, 3),

    rerankEnabled: flag(env.RERANK_ENABLED, false),
    rerankUrl: (env.RERANK_URL ?? 'http://localhost:8001').replace(/\/$/, ''),
    rerankMinScore: num(env.RERANK_MIN_SCORE, 0.2),
    rerankCandidates: num(env.RERANK_CANDIDATES, 20),

    ollamaTimeoutMs: num(env.OLLAMA_TIMEOUT_SECONDS, 120) * 1000,
    ollamaStreamIdleMs: num(env.OLLAMA_STREAM_IDLE_SECONDS, 60) * 1000,
    whisperTimeoutMs: num(env.WHISPER_TIMEOUT_SECONDS, 1800) * 1000,
    ffmpegTimeoutMs: num(env.FFMPEG_TIMEOUT_SECONDS, 900) * 1000,
    rerankTimeoutMs: num(env.RERANK_TIMEOUT_SECONDS, 10) * 1000,
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
