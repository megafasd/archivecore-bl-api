import { extname } from 'node:path';

export type Modality = 'text' | 'audio' | 'video' | 'image';

const TEXT_EXT = ['.txt', '.md', '.markdown', '.pdf'];
const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac', '.webm'];
const VIDEO_EXT = ['.mp4', '.mov', '.mkv', '.webm', '.avi'];
/** Stills only: an animated GIF would be read from its first frame. */
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp'];

/** Decides how a file is ingested, from its MIME type first and its extension second. */
export function detectModality(
  filename: string,
  mime: string,
): Modality | null {
  const ext = extname(filename).toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('image/'))
    return IMAGE_EXT.includes(ext) ? 'image' : null;
  if (mime.startsWith('text/') || mime === 'application/pdf') return 'text';
  if (TEXT_EXT.includes(ext)) return 'text';
  if (VIDEO_EXT.includes(ext)) return 'video';
  if (AUDIO_EXT.includes(ext)) return 'audio';
  if (IMAGE_EXT.includes(ext)) return 'image';
  return null;
}

export const SUPPORTED_EXTENSIONS = [
  ...new Set([...TEXT_EXT, ...AUDIO_EXT, ...VIDEO_EXT, ...IMAGE_EXT]),
];
