import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { extractSpeechAudio, probeDurationMs } from '../ai/ffmpeg';
import { OllamaService } from '../ai/ollama.service';
import { WhisperService } from '../ai/whisper.service';
import { APP_CONFIG, type AppConfig } from '../config';
import { Document } from '../generated/rag';
import { RagClient } from '../grpc/rag-client';
import { StorageService } from '../storage/storage.service';
import { chunkText } from './chunker';
import { extractText } from './extract-text';
import { IngestionEvents } from './ingestion-events';
import { chunkSegments } from './segment-chunker';

/** A chunk ready to embed. Timeline fields are -1 for text documents. */
export interface PreparedChunk {
  content: string;
  tokenCount: number;
  startMs: number;
  endMs: number;
  framePath: string;
}

const TERMINAL = ['ready', 'failed'];

/**
 * Turns uploaded files into searchable chunks:
 *   extract -> chunk -> embed -> store (through the Service Layer).
 *
 * Jobs run one at a time in-process. Model calls compete for one GPU, so
 * running them in parallel would only add VRAM pressure. Status lives in the
 * database, so the UI and a restarted process both see where a job stands.
 */
@Injectable()
export class IngestionService implements OnApplicationBootstrap {
  private readonly logger = new Logger(IngestionService.name);
  private queue: Promise<void> = Promise.resolve();
  private readonly cancelled = new Set<string>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly rag: RagClient,
    private readonly ollama: OllamaService,
    private readonly whisper: WhisperService,
    private readonly storage: StorageService,
    private readonly events: IngestionEvents,
  ) {}

  /** Re-queues documents that were mid-pipeline when the process last stopped. */
  async onApplicationBootstrap() {
    await this.storage.ensureDirs();
    try {
      const { documents } = await this.rag.documents.list({
        scope: '',
        conversationId: '',
      });
      const unfinished = documents.filter((d) => !TERMINAL.includes(d.status));
      for (const doc of unfinished.reverse()) this.enqueue(doc.id);
      if (unfinished.length)
        this.logger.log(`Resumed ${unfinished.length} unfinished document(s)`);
    } catch (e) {
      this.logger.warn(
        `Could not check for unfinished documents: ${(e as Error).message}`,
      );
    }
  }

  enqueue(documentId: string) {
    this.cancelled.delete(documentId);
    this.queue = this.queue.then(() => this.run(documentId));
  }

  /** Stops a queued or running job from writing further results (used on delete). */
  cancel(documentId: string) {
    this.cancelled.add(documentId);
  }

  private async run(documentId: string) {
    if (this.cancelled.has(documentId)) return;
    let doc: Document;
    try {
      doc = await this.rag.documents.get({ id: documentId });
    } catch {
      return; // deleted while queued
    }

    const started = Date.now();
    try {
      const chunks = await this.prepare(doc);
      if (chunks.length === 0)
        throw new Error('No content could be extracted from this file');
      await this.embedAndStore(doc, chunks);
      await this.setStatus(doc, 'ready', {
        message: `${chunks.length} chunks`,
      });
      this.logger.log(
        `${doc.filename}: ${chunks.length} chunks in ${Date.now() - started} ms`,
      );
    } catch (e) {
      if (this.cancelled.has(documentId)) return;
      const error = (e as Error).message;
      this.logger.error(`${doc.filename}: ${error}`);
      await this.setStatus(doc, 'failed', { error }).catch(() => undefined);
    } finally {
      await rm(this.storage.workDir(doc.id), { recursive: true, force: true });
    }
  }

  private async prepare(doc: Document): Promise<PreparedChunk[]> {
    const source = this.storage.sourcePath(doc.id, doc.filename);
    switch (doc.modality) {
      case 'text':
        return this.prepareText(doc, source);
      case 'audio':
        return this.prepareAudio(doc, source);
      default:
        throw new Error(`${doc.modality} ingestion is not implemented yet`);
    }
  }

  private async prepareText(
    doc: Document,
    source: string,
  ): Promise<PreparedChunk[]> {
    await this.setStatus(doc, 'extracting');
    const text = await extractText(source);
    return chunkText(text, {
      maxTokens: this.config.chunkTokens,
      overlapTokens: this.config.chunkOverlap,
    }).map((c) => ({ ...c, startMs: -1, endMs: -1, framePath: '' }));
  }

  /** Audio: normalise with ffmpeg, transcribe with timestamps, pack segments into windows. */
  private async prepareAudio(
    doc: Document,
    source: string,
  ): Promise<PreparedChunk[]> {
    const durationMs = await probeDurationMs(source);
    await this.setStatus(doc, 'transcribing', {
      durationMs,
      message: 'Converting audio',
    });
    const work = this.storage.workDir(doc.id);
    await mkdir(work, { recursive: true });
    const wav = join(work, 'speech.wav');
    await extractSpeechAudio(source, wav);

    this.events.emit({
      documentId: doc.id,
      status: 'transcribing',
      message: 'Running Whisper',
    });
    const transcript = await this.whisper.transcribe(wav);
    if (transcript.segments.length === 0)
      throw new Error('No speech was detected');

    return chunkSegments(transcript.segments, {
      maxTokens: this.config.chunkTokens,
      overlapTokens: this.config.chunkOverlap,
      maxDurationMs: this.config.mediaWindowMs,
    }).map((c) => ({ ...c, framePath: '' }));
  }

  private async embedAndStore(doc: Document, chunks: PreparedChunk[]) {
    await this.setStatus(doc, 'embedding', { progress: 0 });
    const vectors: number[][] = [];
    const batch = 16;
    for (let i = 0; i < chunks.length; i += batch) {
      this.throwIfCancelled(doc.id);
      const slice = chunks.slice(i, i + batch);
      vectors.push(
        ...(await this.ollama.embedDocuments(slice.map((c) => c.content))),
      );
      this.events.emit({
        documentId: doc.id,
        status: 'embedding',
        progress: Math.min(1, (i + slice.length) / chunks.length),
        message: `${i + slice.length}/${chunks.length} chunks embedded`,
      });
    }

    this.throwIfCancelled(doc.id);
    await this.rag.chunks.insertBatch({
      documentId: doc.id,
      chunks: chunks.map((c, i) => ({
        chunkIndex: i,
        content: c.content,
        tokenCount: c.tokenCount,
        startMs: c.startMs,
        endMs: c.endMs,
        framePath: c.framePath,
        embedding: vectors[i],
      })),
    });
  }

  private async setStatus(
    doc: Document,
    status: string,
    extra: {
      error?: string;
      progress?: number;
      message?: string;
      durationMs?: number;
    } = {},
  ) {
    this.throwIfCancelled(doc.id);
    await this.rag.documents.updateStatus({
      id: doc.id,
      status,
      error: extra.error ?? '',
      durationMs: extra.durationMs ?? 0,
    });
    this.events.emit({ documentId: doc.id, status, ...extra });
  }

  private throwIfCancelled(documentId: string) {
    if (this.cancelled.has(documentId)) throw new Error('cancelled');
  }
}
