import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { loadConfig } from 'src/app/common/configs/app.config';
import {
  LoudnessSample,
  parseLoudness,
} from 'src/app/modules/ingestion/domain/utils/delivery.util';
import {
  parseSceneScores,
  pickCuts,
} from 'src/app/modules/ingestion/domain/utils/video-scenes.util';

const exec = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

/** FFMPEG_TIMEOUT_SECONDS: a stuck ffmpeg/ffprobe is killed, so the ingest queue moves on. */
const timeoutMs = () => loadConfig().ffmpegTimeoutMs;

const timedOut = (tool: string) =>
  new Error(`${tool} took longer than ${timeoutMs() / 1000} s and was stopped`);

/** ffprobe with the same timeout as ffmpeg. */
async function ffprobe(args: string[]): Promise<string> {
  try {
    const { stdout } = await exec('ffprobe', args, { timeout: timeoutMs() });
    return stdout;
  } catch (e) {
    if ((e as { killed?: boolean }).killed) throw timedOut('ffprobe');
    throw e;
  }
}

/** Runs ffmpeg (installed in the Business Layer image) and surfaces its stderr on failure. */
export async function ffmpeg(args: string[]): Promise<string> {
  try {
    const { stderr } = await exec(
      'ffmpeg',
      ['-hide_banner', '-nostdin', '-y', ...args],
      {
        maxBuffer: MAX_BUFFER,
        timeout: timeoutMs(),
      },
    );
    return stderr;
  } catch (e) {
    const err = e as {
      code?: string;
      killed?: boolean;
      stderr?: string;
      message: string;
    };
    if (err.killed) throw timedOut('ffmpeg');
    if (err.code === 'ENOENT')
      throw new Error(
        'ffmpeg is not installed (it ships in the business-layer Docker image)',
      );
    throw new Error(
      `ffmpeg failed: ${(err.stderr ?? err.message).split('\n').slice(-4).join(' ')}`,
    );
  }
}

export async function probeDurationMs(path: string): Promise<number> {
  const stdout = await ffprobe([
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    path,
  ]);
  const seconds = Number(stdout.trim());
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0;
}

/** True when the file has at least one audio stream (screen recordings often have none). */
export async function hasAudio(path: string): Promise<boolean> {
  const stdout = await ffprobe([
    '-v',
    'error',
    '-select_streams',
    'a',
    '-show_entries',
    'stream=index',
    '-of',
    'csv=p=0',
    path,
  ]);
  return stdout.trim().length > 0;
}

/**
 * ffprobe's "index,attached_pic" lines for the video streams: true when one is
 * a moving picture. Cover art in an audio file is a video stream too, marked
 * attached_pic=1, and does not count.
 */
export function hasMovingPicture(csv: string): boolean {
  return csv
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .some((line) => line.split(',')[1] !== '1');
}

/**
 * True when the file has a real video stream. A voice note saved as .webm is
 * labelled video/webm by browsers but holds audio only.
 */
export async function hasVideo(path: string): Promise<boolean> {
  const stdout = await ffprobe([
    '-v',
    'error',
    '-select_streams',
    'v',
    '-show_entries',
    'stream=index:stream_disposition=attached_pic',
    '-of',
    'csv=p=0',
    path,
  ]);
  return hasMovingPicture(stdout);
}

/** Whisper's native input: 16 kHz mono 16-bit PCM. */
export function extractSpeechAudio(input: string, outputWav: string) {
  return ffmpeg([
    '-i',
    input,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    outputWav,
  ]);
}

/**
 * Scene cut timestamps from ffmpeg's per-frame scene score. Frames are sampled
 * at 5 fps and 320 px wide, which keeps hard cuts and is fast to decode.
 */
export async function detectSceneCuts(
  input: string,
  threshold: number,
): Promise<number[]> {
  const log = await ffmpeg([
    '-i',
    input,
    '-an',
    '-vf',
    "fps=5,scale=320:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score",
    '-f',
    'null',
    '-',
  ]);
  return pickCuts(parseSceneScores(log), threshold);
}

/** Grabs one frame as a JPEG, scaled so the vision model gets a sensible size. */
export async function extractFrame(
  input: string,
  atMs: number | null,
  outputJpg: string,
  width = 768,
): Promise<void> {
  await ffmpeg(frameArgs(input, atMs, outputJpg, width));
  // ffmpeg can exit 0 having written nothing ("Output file is empty, nothing
  // was encoded"); fail here, plainly, rather than on reading it later.
  const size = await stat(outputJpg).then(
    (s) => s.size,
    () => 0,
  );
  if (size === 0)
    throw new Error(
      atMs === null
        ? 'The image could not be converted'
        : `No frame could be taken at ${(atMs / 1000).toFixed(1)} s`,
    );
}

/**
 * ffmpeg arguments for one JPEG at most `width` wide. `atMs` null is a still
 * image (a photo, a screenshot): no seek. Seeking to 0 before the input is
 * harmless on a video, but on a single camera JPEG (one frame lasting 0.04 s,
 * 6240x4160 yuvj422p) it skipped the only frame, and the photo failed to
 * ingest.
 */
export function frameArgs(
  input: string,
  atMs: number | null,
  outputJpg: string,
  width: number,
): string[] {
  return [
    ...(atMs === null ? [] : ['-ss', (atMs / 1000).toFixed(3)]),
    '-i',
    input,
    '-frames:v',
    '1',
    '-vf',
    `scale='min(${width},iw)':-2`,
    '-q:v',
    '3',
    outputJpg,
  ];
}

/**
 * RMS loudness of each second of a 16 kHz WAV (16000 samples per measurement),
 * in dBFS. Input for the "louder / quieter than usual" delivery notes.
 */
export async function measureLoudness(wav: string): Promise<LoudnessSample[]> {
  const log = await ffmpeg([
    '-i',
    wav,
    '-af',
    'asetnsamples=16000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level',
    '-f',
    'null',
    '-',
  ]);
  return parseLoudness(log);
}
