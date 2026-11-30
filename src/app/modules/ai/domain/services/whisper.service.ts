import { Inject, Injectable, Logger } from '@nestjs/common';
import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import { Agent, FormData, fetch } from 'undici';
import { APP_CONFIG, type AppConfig } from 'src/app/common/configs/app.config';
import { confidenceFromLogprob } from 'src/app/modules/ingestion/domain/utils/confidence.util';
import {
  DroppedSegment,
  dropWordsIn,
  filterHallucinations,
} from 'src/app/modules/ingestion/domain/utils/hallucination.util';
import { TimedSegment } from 'src/app/modules/ingestion/domain/utils/segment-chunker.util';
import { TimedWord } from 'src/app/modules/ingestion/domain/utils/delivery.util';

interface VerboseTranscription {
  text: string;
  language?: string;
  duration?: number;
  segments?: {
    start: number;
    end: number;
    text: string;
    /** Mean log-probability of the decoded tokens (per 30 s window on this server). */
    avg_logprob?: number;
    /** The segment's own words (present when word timestamps are requested). */
    words?: RawWord[] | null;
  }[];
  words?: RawWord[];
}

interface RawWord {
  start: number;
  end: number;
  word: string;
}

const toWord = (w: RawWord): TimedWord => ({
  text: w.word.trim(),
  startMs: Math.round(w.start * 1000),
  endMs: Math.round(w.end * 1000),
});

export interface Transcript {
  segments: TimedSegment[];
  /** Word-level timestamps, used to measure speaking rate and pauses. */
  words: TimedWord[];
  language: string;
  durationMs: number;
  /** Segments removed as hallucinations (repeated or looping text, or timed after the end). */
  dropped: DroppedSegment[];
}

/**
 * Speech-to-text through speaches (faster-whisper) and its OpenAI-compatible API.
 * Segment timestamps are what let citations seek audio and video.
 */
@Injectable()
export class WhisperService {
  private readonly logger = new Logger(WhisperService.name);
  private modelReady = false;
  /**
   * undici's own limits (300 s until headers) would cut off a long
   * transcription before WHISPER_TIMEOUT_SECONDS; the request's signal is
   * the one limit instead.
   */
  private readonly agent = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** fetch with WHISPER_TIMEOUT_SECONDS and a readable error when it runs out. */
  private async call(
    url: string,
    init: { method?: string; body?: FormData } = {},
  ) {
    const timeoutMs = this.config.whisperTimeoutMs;
    try {
      return await fetch(url, {
        ...init,
        dispatcher: this.agent,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if ((e as Error).name === 'TimeoutError')
        throw new Error(`Whisper: no reply in ${timeoutMs / 1000} s`);
      throw e;
    }
  }

  /**
   * @param vocabulary words to spell as the user does (fileVocabulary), sent
   *   as hotwords together with WHISPER_PROMPT's; the prompt stays global.
   */
  async transcribe(
    wavPath: string,
    vocabulary: string[] = [],
  ): Promise<Transcript> {
    await this.ensureModel();
    const form = new FormData();
    form.append('file', await openAsBlob(wavPath), basename(wavPath));
    form.append('model', this.config.whisperModel);
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'segment');
    form.append('timestamp_granularities[]', 'word');
    if (this.config.whisperPrompt) {
      // `prompt` conditions the decoder (mostly the first 30 s window).
      form.append('prompt', this.config.whisperPrompt);
    }
    // `hotwords` biases every window towards these spellings.
    const hotwords = [this.config.whisperPrompt, ...vocabulary]
      .filter(Boolean)
      .join(', ');
    if (hotwords) form.append('hotwords', hotwords);

    const res = await this.call(
      `${this.config.whisperUrl}/v1/audio/transcriptions`,
      { method: 'POST', body: form },
    );
    if (!res.ok) throw new Error(`Whisper: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as VerboseTranscription;

    // Each segment remembers its own words, so dropping a segment drops exactly
    // its words. (Whisper can time an invented segment's words before the
    // segment's reported start, so removing words by time range misses some.)
    const wordsOf = new Map<TimedSegment, TimedWord[]>();
    const segments = (body.segments ?? []).map((s) => {
      // no_speech_prob is not read: it was 0 even on pure noise.
      const segment: TimedSegment = {
        text: s.text.trim(),
        startMs: Math.round(s.start * 1000),
        endMs: Math.round(s.end * 1000),
        confidence: confidenceFromLogprob(s.avg_logprob),
      };
      if (s.words) wordsOf.set(segment, s.words.map(toWord));
      return segment;
    });
    const words = (body.words ?? []).map(toWord);
    const keptWords = (kept: TimedSegment[], dropped: DroppedSegment[]) =>
      wordsOf.size > 0
        ? kept.flatMap((s) => wordsOf.get(s) ?? [])
        : dropWordsIn(words, dropped);
    // Whisper's reported duration is the real audio length, even when its
    // invented segments carry timestamps past it.
    const durationMs = Math.round((body.duration ?? 0) * 1000);

    if (!this.config.whisperFilterHallucinations) {
      return {
        segments,
        words,
        language: body.language ?? '',
        durationMs,
        dropped: [],
      };
    }
    const { kept, dropped } = filterHallucinations(segments, durationMs);
    return {
      segments: kept,
      words: keptWords(kept, dropped),
      language: body.language ?? '',
      durationMs,
      dropped,
    };
  }

  /** speaches downloads models on request; do it once so a fresh volume just works. */
  private async ensureModel() {
    if (this.modelReady) return;
    const id = encodeURIComponent(this.config.whisperModel).replace(
      /%2F/g,
      '/',
    );
    const list = await this.call(`${this.config.whisperUrl}/v1/models`);
    const installed = list.ok
      ? ((await list.json()) as { data: { id: string }[] }).data.some(
          (m) => m.id === this.config.whisperModel,
        )
      : false;
    if (!installed) {
      this.logger.log(
        `Downloading Whisper model ${this.config.whisperModel} (first run only)`,
      );
      const res = await this.call(`${this.config.whisperUrl}/v1/models/${id}`, {
        method: 'POST',
      });
      if (!res.ok)
        throw new Error(
          `Whisper model download failed: ${res.status} ${await res.text()}`,
        );
    }
    this.modelReady = true;
  }
}
