import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

/** Runs ffmpeg (installed in the Business Layer image) and surfaces its stderr on failure. */
export async function ffmpeg(args: string[]): Promise<string> {
  try {
    const { stderr } = await exec(
      'ffmpeg',
      ['-hide_banner', '-nostdin', '-y', ...args],
      {
        maxBuffer: MAX_BUFFER,
      },
    );
    return stderr;
  } catch (e) {
    const err = e as { code?: string; stderr?: string; message: string };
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
  const { stdout } = await exec('ffprobe', [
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
  const { stdout } = await exec('ffprobe', [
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
