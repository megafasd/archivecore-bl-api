import { detectModality, SUPPORTED_EXTENSIONS } from './modality.util';

describe('detectModality', () => {
  it('reads still images as their own modality', () => {
    expect(detectModality('slide.png', 'image/png')).toBe('image');
    expect(detectModality('photo.JPG', 'application/octet-stream')).toBe(
      'image',
    );
    expect(detectModality('shot.webp', '')).toBe('image');
  });

  it('refuses image types it cannot read as a still', () => {
    expect(detectModality('anim.gif', 'image/gif')).toBeNull();
    expect(detectModality('logo.svg', 'image/svg+xml')).toBeNull();
  });

  it('keeps the other modalities as they were', () => {
    expect(detectModality('a.pdf', 'application/pdf')).toBe('text');
    expect(detectModality('a.mp3', 'audio/mpeg')).toBe('audio');
    expect(detectModality('a.mp4', 'video/mp4')).toBe('video');
    expect(detectModality('a.webm', 'audio/webm')).toBe('audio');
  });

  it('lists image extensions as supported', () => {
    expect(SUPPORTED_EXTENSIONS).toEqual(
      expect.arrayContaining(['.png', '.jpg', '.jpeg', '.webp']),
    );
  });
});
