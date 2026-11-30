import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { extractFrame, frameArgs, hasMovingPicture } from './ffmpeg.util';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));
jest.mock('node:fs/promises', () => ({ stat: jest.fn() }));

const run = execFile as unknown as jest.Mock;
const size = stat as unknown as jest.Mock;

describe('frameArgs', () => {
  it('takes a still image without seeking (a seek skipped the only frame of a camera JPEG)', () => {
    const args = frameArgs('/u/photo.jpg', null, '/f/0.jpg', 1024);
    expect(args).not.toContain('-ss');
    expect(args).toEqual([
      '-i',
      '/u/photo.jpg',
      '-frames:v',
      '1',
      '-vf',
      "scale='min(1024,iw)':-2",
      '-q:v',
      '3',
      '/f/0.jpg',
    ]);
  });

  it('seeks to the moment of a video keyframe, before the input', () => {
    expect(frameArgs('/u/v.mp4', 20000, '/f/1.jpg', 768).slice(0, 4)).toEqual([
      '-ss',
      '20.000',
      '-i',
      '/u/v.mp4',
    ]);
  });
});

describe('extractFrame', () => {
  beforeEach(() => {
    // ffmpeg "succeeds" (exit 0), as it does when it encodes nothing.
    run.mockImplementation(
      (
        _cmd: string,
        _args: string[],
        _opts: object,
        cb: (e: null, r: object) => void,
      ) =>
        cb(null, {
          stdout: '',
          stderr: 'Output file is empty, nothing was encoded',
        }),
    );
  });

  it('fails plainly when ffmpeg exits 0 but wrote no image', async () => {
    size.mockRejectedValueOnce(
      Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
    );
    await expect(
      extractFrame('/u/photo.jpg', null, '/f/0.jpg', 1024),
    ).rejects.toThrow('The image could not be converted');
  });

  it('fails plainly on an empty file, naming the moment for a video', async () => {
    size.mockResolvedValueOnce({ size: 0 });
    await expect(extractFrame('/u/v.mp4', 20000, '/f/1.jpg')).rejects.toThrow(
      'No frame could be taken at 20.0 s',
    );
  });

  it('resolves when the image was written', async () => {
    size.mockResolvedValueOnce({ size: 132694 });
    await expect(
      extractFrame('/u/photo.jpg', null, '/f/0.jpg', 1024),
    ).resolves.toBeUndefined();
    const [[, args]] = run.mock.calls as [string, string[]][];
    expect(args).not.toContain('-ss');
  });
});

describe('hasMovingPicture', () => {
  it('is false with no video stream (an audio-only .webm)', () => {
    expect(hasMovingPicture('')).toBe(false);
    expect(hasMovingPicture('\n')).toBe(false);
  });

  it('is false when the only video stream is cover art (attached_pic=1)', () => {
    expect(hasMovingPicture('1,1\n')).toBe(false);
  });

  it('is true for a real video stream, also next to cover art', () => {
    expect(hasMovingPicture('0,0\n')).toBe(true);
    expect(hasMovingPicture('0,1\n1,0\n')).toBe(true);
  });

  it('counts a stream without a disposition field as a picture', () => {
    expect(hasMovingPicture('0\n')).toBe(true);
  });
});
