import { FILE_VOCABULARY_MAX, fileVocabulary } from './file-vocabulary.util';

describe('fileVocabulary', () => {
  it('takes the names in the file name: capitalized, not generic, no extension', () => {
    expect(fileVocabulary('Bramblecove ferry schedule.mp3')).toEqual([
      'Bramblecove',
    ]);
    expect(fileVocabulary('Voice_Note-Ironpine.m4a')).toEqual(['Ironpine']);
    expect(fileVocabulary('qa-ferry.mp3')).toEqual([]);
  });

  it('gives nothing for a camera or recorder name', () => {
    expect(fileVocabulary('DSCF0973.JPG')).toEqual([]);
    expect(fileVocabulary('Recording 12.wav')).toEqual([]);
  });

  it('adds names and codes from the note, once each', () => {
    expect(
      fileVocabulary(
        'gearwhistle.ogg',
        'the guest is Professor Lumen Achterberg, episode 42b of Gearwhistle',
      ),
    ).toEqual(['Professor', 'Lumen', 'Achterberg', '42b', 'Gearwhistle']);
  });

  it('keeps the list short', () => {
    const name = Array.from(
      { length: 20 },
      (_, i) => `Word${'x'.repeat(i)}`,
    ).join(' ');
    expect(fileVocabulary(`${name}.mp3`)).toHaveLength(FILE_VOCABULARY_MAX);
  });
});
