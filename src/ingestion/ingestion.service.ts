import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  detectSceneCuts,
  extractFrame,
  extractSpeechAudio,
  hasAudio,
  probeDurationMs,
} from '../ai/ffmpeg';
import { OllamaService } from '../ai/ollama.service';
import { WhisperService } from '../ai/whisper.service';
import { APP_CONFIG, type AppConfig } from '../config';
import { Document } from '../generated/rag';
import { RagClient } from '../grpc/rag-client';
import { StorageService } from '../storage/storage.service';
import { countTokens } from '../tokens/tokens';
import { chunkText } from './chunker';
import { extractText } from './extract-text';
import { IngestionEvents } from './ingestion-events';
import { chunkSegments, TimedSegment } from './segment-chunker';
import { planScenes, segmentsByScene } from './video-scenes';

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
      case 'video':
        return this.prepareVideo(doc, source);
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
    const segments = await this.transcribe(doc, source, durationMs);
    if (segments.length === 0) throw new Error('No speech was detected');

    return chunkSegments(segments, {
      maxTokens: this.config.chunkTokens,
      overlapTokens: this.config.chunkOverlap,
      maxDurationMs: this.config.mediaWindowMs,
    }).map((c) => ({ ...c, framePath: '' }));
  }

  /**
   * Video: one chunk per scene that fuses what is said with what is shown.
   *   1. keyframes at scene changes (plus a floor of one per window, capped)
   *   2. Whisper on the audio track, if there is one
   *   3. a vision caption per keyframe, including on-screen text
   *   4. "Speech: … / On screen: …" chunks carrying the scene's time range and keyframe
   */
  private async prepareVideo(
    doc: Document,
    source: string,
  ): Promise<PreparedChunk[]> {
    const durationMs = await probeDurationMs(source);
    await this.setStatus(doc, 'extracting', {
      durationMs,
      message: 'Detecting scene changes',
    });
    const cuts = await detectSceneCuts(source, this.config.sceneThreshold);
    const scenes = planScenes(cuts, durationMs, {
      maxSceneMs: this.config.mediaWindowMs,
      minSceneMs: 2000,
      maxScenes: this.config.maxKeyframes,
    });
    if (scenes.length === 0) throw new Error('Could not read the video');

    const framesDir = this.storage.framesDir(doc.id);
    await mkdir(framesDir, { recursive: true });
    const frames: string[] = [];
    for (const scene of scenes) {
      this.throwIfCancelled(doc.id);
      const frame = join(framesDir, `${scene.index}.jpg`);
      await extractFrame(source, scene.frameAtMs, frame);
      frames.push(frame);
      this.events.emit({
        documentId: doc.id,
        status: 'extracting',
        progress: frames.length / scenes.length,
        message: `${frames.length}/${scenes.length} keyframes (${cuts.length} cuts detected)`,
      });
    }

    const segments = (await hasAudio(source))
      ? await this.transcribe(doc, source, durationMs)
      : [];
    const speechByScene = segmentsByScene(scenes, segments);

    await this.setStatus(doc, 'captioning', { progress: 0 });
    const captions: string[] = [];
    for (const scene of scenes) {
      this.throwIfCancelled(doc.id);
      const narration = speechByScene[scene.index].map((s) => s.text).join(' ');
      const image = (await readFile(frames[scene.index])).toString('base64');
      captions.push(
        await this.ollama.caption(image, narration).catch((e: Error) => {
          this.logger.warn(`caption ${scene.index} failed: ${e.message}`);
          return '';
        }),
      );
      this.events.emit({
        documentId: doc.id,
        status: 'captioning',
        progress: captions.length / scenes.length,
        message: `${captions.length}/${scenes.length} keyframes described`,
      });
    }

    return scenes.flatMap((scene) => {
      const visual = captions[scene.index] || '(no description)';
      const framePath = this.storage.toRelative(frames[scene.index]);
      const fuse = (speech: string) =>
        `Speech: ${speech || '(none)'}\nOn screen: ${visual}`;
      const speech = speechByScene[scene.index];
      const whole = fuse(speech.map((s) => s.text).join(' '));
      const base = { startMs: scene.startMs, endMs: scene.endMs, framePath };

      if (countTokens(whole) <= this.config.chunkTokens) {
        return [{ ...base, content: whole, tokenCount: countTokens(whole) }];
      }
      // Long narration over one shot: split the speech, repeat the visual in each part.
      const room = Math.max(
        this.config.chunkOverlap + 20,
        this.config.chunkTokens - countTokens(fuse('')),
      );
      return chunkSegments(speech, {
        maxTokens: room,
        overlapTokens: Math.min(this.config.chunkOverlap, Math.floor(room / 2)),
      }).map((w) => {
        const content = fuse(w.content);
        return {
          content,
          tokenCount: countTokens(content),
          startMs: Math.max(scene.startMs, w.startMs),
          endMs: Math.min(scene.endMs, w.endMs),
          framePath,
        };
      });
    });
  }

  /** ffmpeg to 16 kHz mono WAV, then Whisper with segment timestamps. */
  private async transcribe(
    doc: Document,
    source: string,
    durationMs: number,
  ): Promise<TimedSegment[]> {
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
    return (await this.whisper.transcribe(wav)).segments;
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
