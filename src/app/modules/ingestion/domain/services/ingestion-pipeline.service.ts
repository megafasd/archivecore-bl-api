import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  describeTone,
  OllamaService,
} from 'src/app/modules/ai/domain/services/ollama.service';
import {
  detectSceneCuts,
  extractFrame,
  extractSpeechAudio,
  hasAudio,
  measureLoudness,
  probeDurationMs,
} from 'src/app/modules/ai/domain/utils/ffmpeg.util';
import { WhisperService } from 'src/app/modules/ai/domain/services/whisper.service';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import { APP_CONFIG, type AppConfig } from 'src/app/common/configs/app.config';
import {
  type DocumentProgressEvent,
  EVENTS,
} from 'src/app/common/constants/event.constants';
import { EventBusService } from 'src/app/common/services/event-bus.service';
import { StorageService } from 'src/app/common/services/storage.service';
import { embeddingInput } from 'src/app/common/utils/embedding-input.util';
import { countTokens } from 'src/app/common/utils/token-count.util';
import { IChunkService } from 'src/app/modules/chunk/domain/interfaces/chunk-service.interface';
import { IDocumentService } from 'src/app/modules/document/domain/interfaces/document-service.interface';
import { IIngestionPipelineService } from '../interfaces/ingestion-pipeline-service.interface';
import { chunkConfidence, describeConfidence } from '../utils/confidence.util';
import { chunkSegments, TimedSegment } from '../utils/segment-chunker.util';
import { chunkText } from '../utils/chunker.util';
import {
  deliveryApplies,
  deliveryBaseline,
  describeDelivery,
  LoudnessSample,
  MIN_WORDS,
  MIN_WORDS_PER_MINUTE,
  TimedWord,
} from '../utils/delivery.util';
import {
  extractText,
  renderPdfPage,
  scannedPages,
} from '../utils/extract-text.util';
import { planScenes, segmentsByScene } from '../utils/video-scenes.util';
import { fileVocabulary } from '../utils/file-vocabulary.util';

/** A chunk ready to embed. Timeline fields are -1 for text documents. */
export interface PreparedChunk {
  content: string;
  tokenCount: number;
  startMs: number;
  endMs: number;
  framePath: string;
  /** 1-based PDF page; 0 when not paged. */
  page: number;
}

/** Everything measured from a recording's audio track. */
interface Speech {
  segments: TimedSegment[];
  words: TimedWord[];
  /** Empty when delivery notes are disabled. */
  loudness: LoudnessSample[];
}

/** An audio or video chunk before its Delivery/Tone lines are added. */
interface MediaDraft {
  speech: string;
  /** Keyframe description for video; null for audio. */
  visual: string | null;
  startMs: number;
  endMs: number;
  framePath: string;
}

/** Room left in media chunks for the Transcript, Delivery and Tone lines. */
const ANNOTATION_RESERVE_TOKENS = 70;

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * Turns an uploaded file into searchable chunks:
 *   extract -> (transcribe, caption) -> chunk -> embed -> store in the service layer.
 *
 * Called by the BullMQ processor, one job at a time: model calls share one GPU.
 * Status is written to the service layer at every stage, and each step is also
 * published as a document.progress event for the document module's SSE stream.
 */
@Injectable()
export class IngestionPipelineService extends IIngestionPipelineService {
  private readonly logger = new Logger(IngestionPipelineService.name);
  /**
   * Documents deleted while queued or running, from document.deleted events
   * in this process. A fast path only: an event can reach another process,
   * or arrive before a restart, so the pipeline also treats a document that
   * no longer exists (404 from the service layer) as cancelled.
   */
  private readonly cancelled = new Set<string>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly documentService: IDocumentService,
    private readonly chunkService: IChunkService,
    private readonly ollama: OllamaService,
    private readonly whisper: WhisperService,
    private readonly storage: StorageService,
    private readonly bus: EventBusService,
  ) {
    super();
  }

  /** Stops a queued or running job from writing further results. */
  cancel(documentId: string) {
    this.cancelled.add(documentId);
  }

  /** Never throws: failures are recorded on the document as status "failed". */
  async run(documentId: string) {
    if (this.cancelled.delete(documentId)) return;
    let doc: Document;
    try {
      doc = await this.documentService.getDocument(documentId);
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
      this.cancelled.delete(documentId);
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
      case 'image':
        return this.prepareImage(doc, source);
      default:
        throw new Error(`${doc.modality} ingestion is not implemented yet`);
    }
  }

  /**
   * Text, Markdown and PDF. A PDF is chunked page by page, so every chunk can
   * cite its page; a page with no text layer (a scan) is read by the vision
   * model first (OCR), up to ocrMaxPages per document.
   */
  private async prepareText(
    doc: Document,
    source: string,
  ): Promise<PreparedChunk[]> {
    await this.setStatus(doc, 'extracting');
    const extracted = await extractText(source);
    const scanned = scannedPages(extracted);
    if (scanned.length > 0) {
      const toRead = scanned.slice(0, this.config.ocrMaxPages);
      if (toRead.length < scanned.length)
        this.logger.warn(
          `${doc.filename}: ${scanned.length} scanned pages; reading the first ${toRead.length} (OCR_MAX_PAGES)`,
        );
      await this.setStatus(doc, 'captioning', {
        progress: 0,
        message: `Reading ${toRead.length} scanned page(s)`,
      });
      const byPage = new Map(extracted.pages.map((p) => [p.page, p]));
      for (const [i, page] of toRead.entries()) {
        this.throwIfCancelled(doc.id);
        const image = await renderPdfPage(source, page);
        const text = await this.ollama
          .readPage(image.toString('base64'))
          .catch((e: Error) => {
            this.logger.warn(`OCR of page ${page} failed: ${e.message}`);
            return '';
          });
        byPage.get(page)!.text = text;
        this.progress({
          documentId: doc.id,
          status: 'captioning',
          progress: (i + 1) / toRead.length,
          message: `${i + 1}/${toRead.length} scanned pages read`,
        });
      }
    }

    const opts = {
      maxTokens: this.config.chunkTokens,
      overlapTokens: this.config.chunkOverlap,
    };
    return extracted.pages.flatMap((p) =>
      chunkText(p.text, opts).map((c) => ({
        ...c,
        startMs: -1,
        endMs: -1,
        framePath: '',
        page: p.page,
      })),
    );
  }

  /**
   * A still image (screenshot, photo, slide): normalised to a JPEG the
   * vision model reads well, described with its text transcribed, and kept as
   * the chunk's picture, so answers can show it and the model sees it again.
   */
  private async prepareImage(
    doc: Document,
    source: string,
  ): Promise<PreparedChunk[]> {
    await this.setStatus(doc, 'extracting', {
      message: 'Preparing the image',
    });
    const framesDir = this.storage.framesDir(doc.id);
    await mkdir(framesDir, { recursive: true });
    const frame = join(framesDir, '0.jpg');
    // A still: no seek. ffmpeg's own words ("Cannot determine format of input
    // stream 0:0 after EOF") reach the user and the model, so say it plainly
    // and keep the detail in the log.
    await extractFrame(source, null, frame, 1024).catch((e: Error) => {
      this.logger.warn(`${doc.filename}: ${e.message}`);
      throw new Error(
        'The image could not be read; the file may be damaged or not an image',
      );
    });

    await this.setStatus(doc, 'captioning', { progress: 0 });
    const image = (await readFile(frame)).toString('base64');
    const description = (await this.ollama.describeImage(image)).trim();
    if (!description) throw new Error('The image could not be described');

    const framePath = this.storage.toRelative(frame);
    return chunkText(`On screen: ${description}`, {
      maxTokens: this.config.chunkTokens,
      overlapTokens: this.config.chunkOverlap,
    }).map((c) => ({ ...c, startMs: -1, endMs: -1, framePath, page: 0 }));
  }

  /** Audio: normalise with ffmpeg, transcribe with timestamps, pack segments into windows. */
  private async prepareAudio(
    doc: Document,
    source: string,
  ): Promise<PreparedChunk[]> {
    const durationMs = await probeDurationMs(source);
    const speech = await this.transcribe(doc, source, durationMs);
    if (speech.segments.length === 0) throw new Error('No speech was detected');

    const drafts = chunkSegments(speech.segments, {
      maxTokens: this.config.chunkTokens - this.annotationReserve(),
      overlapTokens: this.config.chunkOverlap,
      maxDurationMs: this.config.mediaWindowMs,
    }).map((c) => ({
      speech: c.content,
      visual: null,
      startMs: c.startMs,
      endMs: c.endMs,
      framePath: '',
    }));
    return this.annotate(doc, drafts, speech, durationMs);
  }

  /** Tokens kept free in media chunks for the Transcript/Delivery/Tone lines. */
  private annotationReserve(): number {
    return this.config.deliveryEnabled ||
      this.config.sentimentEnabled ||
      this.config.whisperLowConfidence > 0
      ? ANNOTATION_RESERVE_TOKENS
      : 0;
  }

  /**
   * Adds how sure the transcript is (Transcript, from Whisper's confidence),
   * how each media chunk was said (Delivery, from word timings and loudness)
   * and what it expresses (Tone, from the transcript text), then renders the
   * final chunk text. Lines appear only when something stands out.
   */
  private async annotate(
    doc: Document,
    drafts: MediaDraft[],
    speech: Speech,
    durationMs: number,
    cutsMs: number[] = [],
  ): Promise<PreparedChunk[]> {
    // Guard: a file with little speech (music, a mostly silent demo) gets no delivery notes.
    let withDelivery = this.config.deliveryEnabled;
    if (withDelivery && !deliveryApplies(speech.words, durationMs)) {
      withDelivery = false;
      const wpm = Math.round(speech.words.length / (durationMs / 60_000 || 1));
      this.logger.log(
        `${doc.filename}: ${wpm} words/min, below ${MIN_WORDS_PER_MINUTE}; no delivery notes`,
      );
    }
    const confidence = drafts.map((d) =>
      d.speech
        ? describeConfidence(
            chunkConfidence(speech.segments, d.startMs, d.endMs),
            this.config.whisperLowConfidence,
          )
        : '',
    );
    const baseline = deliveryBaseline(speech.words, speech.loudness);
    const delivery = drafts.map((d) =>
      withDelivery && d.speech
        ? describeDelivery(
            d.startMs,
            d.endMs,
            speech.words,
            speech.loudness,
            baseline,
            { cutsMs },
          )
        : '',
    );

    const tones: string[] = drafts.map(() => '');
    if (this.config.sentimentEnabled) {
      await this.setStatus(doc, 'analyzing', { progress: 0 });
      for (let i = 0; i < drafts.length; i++) {
        this.throwIfCancelled(doc.id);
        if (wordCount(drafts[i].speech) >= MIN_WORDS) {
          tones[i] = await this.ollama
            .tone(drafts[i].speech)
            .then(describeTone)
            .catch((e: Error) => {
              this.logger.warn(`tone ${i} failed: ${e.message}`);
              return '';
            });
        }
        this.progress({
          documentId: doc.id,
          status: 'analyzing',
          progress: (i + 1) / drafts.length,
          message: `${i + 1}/${drafts.length} passages analyzed`,
        });
      }
    }

    return drafts.map((d, i) => {
      const notes = [confidence[i], delivery[i], tones[i]].filter(Boolean);
      const content =
        d.visual === null
          ? [d.speech, ...notes].join('\n')
          : [
              `Speech: ${d.speech || '(none)'}`,
              ...notes,
              `On screen: ${d.visual}`,
            ].join('\n');
      return {
        content,
        tokenCount: countTokens(content),
        startMs: d.startMs,
        endMs: d.endMs,
        framePath: d.framePath,
        page: 0,
      };
    });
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
      this.progress({
        documentId: doc.id,
        status: 'extracting',
        progress: frames.length / scenes.length,
        message: `${frames.length}/${scenes.length} keyframes (${cuts.length} cuts detected)`,
      });
    }

    const speech: Speech = (await hasAudio(source))
      ? await this.transcribe(doc, source, durationMs)
      : { segments: [], words: [], loudness: [] };
    const speechByScene = segmentsByScene(scenes, speech.segments);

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
      this.progress({
        documentId: doc.id,
        status: 'captioning',
        progress: captions.length / scenes.length,
        message: `${captions.length}/${scenes.length} keyframes described`,
      });
    }

    // Tone runs after captioning, while the chat model is still loaded.
    const budget = this.config.chunkTokens - this.annotationReserve();
    const drafts = scenes.flatMap((scene): MediaDraft[] => {
      const visual = captions[scene.index] || '(no description)';
      const framePath = this.storage.toRelative(frames[scene.index]);
      const sceneSpeech = speechByScene[scene.index];
      const text = sceneSpeech.map((s) => s.text).join(' ');
      const fixed = countTokens(`Speech: \nOn screen: ${visual}`);

      if (countTokens(text) + fixed <= budget) {
        return [
          {
            speech: text,
            visual,
            startMs: scene.startMs,
            endMs: scene.endMs,
            framePath,
          },
        ];
      }
      // Long narration over one shot: split the speech, repeat the visual in each part.
      const room = Math.max(this.config.chunkOverlap + 20, budget - fixed);
      return chunkSegments(sceneSpeech, {
        maxTokens: room,
        overlapTokens: Math.min(this.config.chunkOverlap, Math.floor(room / 2)),
      }).map((w) => ({
        speech: w.content,
        visual,
        startMs: Math.max(scene.startMs, w.startMs),
        endMs: Math.min(scene.endMs, w.endMs),
        framePath,
      }));
    });
    return this.annotate(doc, drafts, speech, durationMs, cuts);
  }

  /**
   * ffmpeg to 16 kHz mono WAV, loudness per second from the same WAV, then
   * Whisper with segment and word timestamps.
   */
  private async transcribe(
    doc: Document,
    source: string,
    durationMs: number,
  ): Promise<Speech> {
    await this.setStatus(doc, 'transcribing', {
      durationMs,
      message: 'Converting audio',
    });
    const work = this.storage.workDir(doc.id);
    await mkdir(work, { recursive: true });
    const wav = join(work, 'speech.wav');
    await extractSpeechAudio(source, wav);
    const loudness = this.config.deliveryEnabled
      ? await measureLoudness(wav)
      : [];

    this.progress({
      documentId: doc.id,
      status: 'transcribing',
      message: 'Running Whisper',
    });
    const t = await this.whisper.transcribe(
      wav,
      fileVocabulary(doc.filename, doc.note),
    );
    if (t.dropped.length > 0) {
      for (const d of t.dropped) {
        this.logger.warn(
          `${doc.filename}: dropped ${d.reason} segment ` +
            `${(d.segment.startMs / 1000).toFixed(1)}-${(d.segment.endMs / 1000).toFixed(1)}s ` +
            `"${d.segment.text.slice(0, 60)}"`,
        );
      }
      this.progress({
        documentId: doc.id,
        status: 'transcribing',
        message: `Removed ${t.dropped.length} unreliable segment${t.dropped.length === 1 ? '' : 's'}`,
      });
    }
    return { segments: t.segments, words: t.words, loudness };
  }

  private async embedAndStore(doc: Document, chunks: PreparedChunk[]) {
    await this.setStatus(doc, 'embedding', { progress: 0 });
    const vectors: number[][] = [];
    const batch = 16;
    for (let i = 0; i < chunks.length; i += batch) {
      this.throwIfCancelled(doc.id);
      const slice = chunks.slice(i, i + batch);
      vectors.push(
        // Embedded with the file name for context; the stored content is unchanged.
        ...(await this.ollama.embedDocuments(
          slice.map((c) => embeddingInput(doc.filename, c.content)),
        )),
      );
      this.progress({
        documentId: doc.id,
        status: 'embedding',
        progress: Math.min(1, (i + slice.length) / chunks.length),
        message: `${i + slice.length}/${chunks.length} chunks embedded`,
      });
    }

    this.throwIfCancelled(doc.id);
    // A delete handled by another process never reached `cancelled`: check
    // the document still exists before writing its chunks.
    await this.documentService
      .getDocument(doc.id)
      .catch((e: unknown) => this.cancelIfGone(doc.id, e));
    await this.chunkService.createChunks(
      doc.id,
      chunks.map((c, i) => ({
        chunkIndex: i,
        content: c.content,
        tokenCount: c.tokenCount,
        startMs: c.startMs,
        endMs: c.endMs,
        framePath: c.framePath,
        page: c.page,
        embedding: vectors[i],
      })),
    );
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
    await this.documentService
      .updateDocumentStatus({
        id: doc.id,
        status,
        error: extra.error ?? '',
        durationMs: extra.durationMs ?? 0,
      })
      .catch((e: unknown) => this.cancelIfGone(doc.id, e));
    this.progress({ documentId: doc.id, status, ...extra });
  }

  private throwIfCancelled(documentId: string) {
    if (this.cancelled.has(documentId)) throw new Error('cancelled');
  }

  /** A 404 means the document was deleted: stop like a cancel. Rethrows anything else. */
  private cancelIfGone(documentId: string, e: unknown): never {
    // grpcCall surfaces a service-layer NOT_FOUND as an HttpException(404).
    if (e instanceof HttpException && e.getStatus() === 404) {
      this.cancelled.add(documentId);
      throw new Error('cancelled');
    }
    throw e;
  }

  /** Fire-and-forget: progress is advisory, the stored status is the source of truth. */
  private progress(event: DocumentProgressEvent) {
    void this.bus.publish(EVENTS.documentProgress, event);
  }
}
