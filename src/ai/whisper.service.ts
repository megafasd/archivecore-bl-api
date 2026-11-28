import { Inject, Injectable, Logger } from '@nestjs/common';
import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import { APP_CONFIG, type AppConfig } from '../config';
import { TimedSegment } from '../ingestion/segment-chunker';

interface VerboseTranscription {
  text: string;
  language?: string;
  duration?: number;
  segments?: { start: number; end: number; text: string }[];
}

export interface Transcript {
  segments: TimedSegment[];
  language: string;
  durationMs: number;
}

/**
 * Speech-to-text through speaches (faster-whisper) and its OpenAI-compatible API.
 * Segment timestamps are what let citations seek audio and video.
 */
@Injectable()
export class WhisperService {
  private readonly logger = new Logger(WhisperService.name);
  private modelReady = false;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async transcribe(wavPath: string): Promise<Transcript> {
    await this.ensureModel();
    const form = new FormData();
    form.append('file', await openAsBlob(wavPath), basename(wavPath));
    form.append('model', this.config.whisperModel);
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'segment');

    const res = await fetch(
      `${this.config.whisperUrl}/v1/audio/transcriptions`,
      {
        method: 'POST',
        body: form,
      },
    );
    if (!res.ok) throw new Error(`Whisper: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as VerboseTranscription;

    const segments = (body.segments ?? []).map((s) => ({
      text: s.text.trim(),
      startMs: Math.round(s.start * 1000),
      endMs: Math.round(s.end * 1000),
    }));
    return {
      segments,
      language: body.language ?? '',
      durationMs: Math.round((body.duration ?? 0) * 1000),
    };
  }

  /** speaches downloads models on request; do it once so a fresh volume just works. */
  private async ensureModel() {
    if (this.modelReady) return;
    const id = encodeURIComponent(this.config.whisperModel).replace(
      /%2F/g,
      '/',
    );
    const list = await fetch(`${this.config.whisperUrl}/v1/models`);
    const installed = list.ok
      ? ((await list.json()) as { data: { id: string }[] }).data.some(
          (m) => m.id === this.config.whisperModel,
        )
      : false;
    if (!installed) {
      this.logger.log(
        `Downloading Whisper model ${this.config.whisperModel} (first run only)`,
      );
      const res = await fetch(`${this.config.whisperUrl}/v1/models/${id}`, {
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
