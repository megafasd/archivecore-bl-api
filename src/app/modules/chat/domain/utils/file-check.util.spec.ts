import {
  FILE_CHECK_MAX_CHARS,
  fileCheckPrompt,
  findingsInstruction,
  parseFileCheck,
} from './file-check.util';

const text =
  'Project Lanternfish has a budget of 4.6 million, led by Captain Imogen Reyes.';

describe('parseFileCheck', () => {
  it('keeps a yes whose quote comes from the file', () => {
    expect(
      parseFileCheck(
        '{"answers":true,"quote":"led by Captain Imogen Reyes"}',
        'v.mp4',
        text,
      ),
    ).toEqual({
      filename: 'v.mp4',
      answers: true,
      quote: 'led by Captain Imogen Reyes',
    });
  });

  it('turns a yes with an invented quote into no', () => {
    expect(
      parseFileCheck(
        '{"answers":true,"quote":"Captain Drizzle steers the ship"}',
        'v.mp4',
        text,
      ).answers,
    ).toBe(false);
  });

  it('reads a no, and unreadable output as no', () => {
    expect(
      parseFileCheck('{"answers":false,"quote":""}', 'v.mp4', text).answers,
    ).toBe(false);
    expect(parseFileCheck('not json', 'v.mp4', text).answers).toBe(false);
  });
});

describe('findingsInstruction', () => {
  it('lists every file and asks to name every yes', () => {
    const line = findingsInstruction([
      {
        filename: 'ferry.mp3',
        answers: true,
        quote: 'The captain is Odessa Marlowe',
      },
      { filename: 'receipt.jpg', answers: false, quote: '' },
    ]);
    expect(line).toContain(
      '- ferry.mp3: yes ("The captain is Odessa Marlowe")',
    );
    expect(line).toContain('- receipt.jpg: no');
    expect(line).toContain('name every file marked yes');
  });
});

describe('fileCheckPrompt', () => {
  it('fences the file text and caps it', () => {
    const p = fileCheckPrompt(
      'Who?',
      'a.md',
      'x'.repeat(FILE_CHECK_MAX_CHARS + 50),
    );
    expect(p).toContain('<file>');
    expect(p.match(/x/g)!.length).toBe(FILE_CHECK_MAX_CHARS);
  });
});
