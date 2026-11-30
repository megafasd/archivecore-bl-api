import {
  answeredWithoutFiles,
  interleave,
  parseCondensed,
  pointsAtFile,
  recentSentFiles,
  routerFiles,
} from './focus.util';

describe('recentSentFiles', () => {
  const msg = (role: string, ...files: string[]) => ({
    role,
    attachments: files.map((f) => ({ documentId: `id-${f}`, filename: f })),
  });

  it('returns the newest distinct files from user messages', () => {
    const history = [
      msg('user', 'eileen.mp3'),
      msg('assistant'),
      msg('user', 'band.mp3', 'handbook.md'),
      msg('assistant'),
      msg('user'),
    ];
    expect(recentSentFiles(history).map((f) => f.filename)).toEqual([
      'band.mp3',
      'handbook.md',
      'eileen.mp3',
    ]);
    expect(recentSentFiles(history, 1).map((f) => f.filename)).toEqual([
      'band.mp3',
    ]);
  });

  it('keeps the newest copy of a repeated name', () => {
    const history = [
      { role: 'user', attachments: [{ documentId: 'old', filename: 'a.mp3' }] },
      { role: 'user', attachments: [{ documentId: 'new', filename: 'a.mp3' }] },
    ];
    expect(recentSentFiles(history)).toEqual([
      { documentId: 'new', filename: 'a.mp3' },
    ]);
  });
});

describe('parseCondensed', () => {
  const files = [{ documentId: 'd1', filename: 'handbook.md' }];

  it('reads the query and the named file', () => {
    expect(
      parseCondensed(
        '{"query":"summary of the Zorblax handbook","file":"handbook.md"}',
        'x',
        files,
      ),
    ).toMatchObject({
      query: 'summary of the Zorblax handbook',
      fileId: 'd1',
      correction: null,
      fact: null,
    });
  });

  it('treats none or an unknown file as no file', () => {
    expect(
      parseCondensed('{"query":"haiku about autumn","file":"none"}', 'x', files)
        .fileId,
    ).toBeNull();
    expect(
      parseCondensed('{"query":"q","file":"other.pdf"}', 'x', files).fileId,
    ).toBeNull();
  });

  it('ignores correction wording when the model says the message is not a correction', () => {
    const reply = (flag: boolean) =>
      `{"corrects_file":${flag},"wrong":"top of my mind","right":"top of my lip","fact":"","query":"q","file":"none"}`;
    const msg = "It's 'Top of my lip!'";
    expect(parseCondensed(reply(false), msg, files).correction).toBeNull();
    expect(parseCondensed(reply(true), msg, files).correction).toEqual({
      wrong: 'top of my mind',
      right: 'top of my lip',
    });
  });

  it('drops a correction whose wording is not in the latest message (copied from history)', () => {
    const reply =
      '{"corrects_file":true,"wrong":"top of my mind","right":"top of my lip","fact":"","query":"q","file":"none"}';
    expect(
      parseCondensed(reply, "What's the line after 'top of my mind'?", files)
        .correction,
    ).toBeNull();
  });

  it('drops a fact the message does not state', () => {
    const reply = (fact: string) =>
      `{"corrects_file":false,"wrong":"","right":"","fact":"${fact}","query":"q","file":"none"}`;
    expect(
      parseCondensed(
        reply('Singer: Ivo Brandt'),
        'Is the singer in the band?',
        files,
      ).fact,
    ).toBeNull();
    expect(
      parseCondensed(reply('Artist: Ivo Brandt'), "It's by Ivo Brandt.", files)
        .fact,
    ).toBe('Artist: Ivo Brandt');
  });

  it('reads the route, defaulting to content', () => {
    const route = (json: string) => parseCondensed(json, 'x', files).route;
    expect(route('{"route":"inventory","query":"q"}')).toBe('inventory');
    expect(route('{"route":"general","query":"q"}')).toBe('general');
    expect(route('{"route":"content","query":"q"}')).toBe('content');
    expect(route('{"route":"search","query":"q"}')).toBe('content');
    expect(route('{"query":"q"}')).toBe('content');
  });

  it('falls back to the raw message on bad output', () => {
    expect(parseCondensed('not json', 'latest message', files)).toEqual({
      route: 'content',
      query: 'latest message',
      fileId: null,
      correction: null,
      fact: null,
      refersTo: 'new_question',
    });
    expect(
      parseCondensed('{"file":"handbook.md"}', 'latest message', files),
    ).toMatchObject({ query: 'latest message', fileId: 'd1' });
  });

  it('reads what the message refers to; unknown or missing is a new question', () => {
    const r = (v: string) =>
      parseCondensed(`{"query":"q","refers_to":"${v}"}`, 'x', files).refersTo;
    expect(r('previous_answer')).toBe('previous_answer');
    expect(r('file')).toBe('file');
    expect(r('new_question')).toBe('new_question');
    expect(r('the answer')).toBe('new_question');
    expect(parseCondensed('{"query":"q"}', 'x', files).refersTo).toBe(
      'new_question',
    );
  });

  it('reads a correction and a stated fact', () => {
    const r = parseCondensed(
      '{"query":"line about the boot","file":"handbook.md","wrong":"top of my mind","right":"top of my lip","fact":"Artist: Ivo Brandt"}',
      "It's 'top of my lip' and it's by Ivo Brandt",
      files,
    );
    expect(r.correction).toEqual({
      wrong: 'top of my mind',
      right: 'top of my lip',
    });
    expect(r.fact).toBe('Artist: Ivo Brandt');
  });

  it('treats empty correction and fact fields as none', () => {
    const r = parseCondensed(
      '{"query":"q","file":"none","wrong":"","right":"","fact":"none"}',
      'x',
      files,
    );
    expect(r.correction).toBeNull();
    expect(r.fact).toBeNull();
  });
});

describe('interleave', () => {
  it('takes each list in turn, keeping each list in its own order', () => {
    expect(
      interleave([
        ['a1', 'a2', 'a3'],
        ['b1', 'b2', 'b3'],
      ]),
    ).toEqual(['a1', 'b1', 'a2', 'b2', 'a3', 'b3']);
  });

  it('runs on with the longer lists once a short one is used up', () => {
    expect(interleave([['a1'], ['b1', 'b2', 'b3'], ['c1', 'c2']])).toEqual([
      'a1',
      'b1',
      'c1',
      'b2',
      'c2',
      'b3',
    ]);
  });

  it('leaves one list as it is, and handles none', () => {
    expect(interleave([['a1', 'a2']])).toEqual(['a1', 'a2']);
    expect(interleave([])).toEqual([]);
  });
});

describe('routerFiles', () => {
  const earlier = [
    { documentId: 'a', filename: 'PHOTO_A.JPG' },
    { documentId: 'old-b', filename: 'PHOTO_B.JPG' },
  ];

  it('offers the files sent with this message first, marked, then the earlier ones', () => {
    expect(
      routerFiles([{ documentId: 'b', filename: 'PHOTO_B.JPG' }], earlier),
    ).toEqual([
      { documentId: 'b', filename: 'PHOTO_B.JPG', withMessage: true },
      { documentId: 'a', filename: 'PHOTO_A.JPG' },
    ]);
  });

  it('is the earlier files alone when nothing is sent', () => {
    expect(routerFiles([], earlier)).toEqual(earlier);
  });
});

describe('answeredWithoutFiles', () => {
  const names = ['ferry.mp3', 'Velora Oct SOA.pdf'];
  it('is true for an answer with no citations that names no item', () => {
    expect(
      answeredWithoutFiles({ citations: [], content: 'Ottawa.' }, names),
    ).toBe(true);
  });
  it('is false when anything was cited or used', () => {
    expect(
      answeredWithoutFiles({ citations: [{}], content: 'Ottawa.' }, names),
    ).toBe(false);
  });
  it('is false for a list of the items (inventory), by full name or by name without extension', () => {
    expect(
      answeredWithoutFiles(
        { citations: [], content: 'You have FERRY.MP3.' },
        names,
      ),
    ).toBe(false);
    expect(
      answeredWithoutFiles(
        { citations: [], content: 'One is Velora Oct SOA.' },
        names,
      ),
    ).toBe(false);
  });
  it('is false with no earlier answer', () => {
    expect(answeredWithoutFiles(undefined, names)).toBe(false);
  });
});

describe('pointsAtFile', () => {
  it.each([
    'in the recording, who?',
    'what about the photo',
    'Summarize the file I sent',
    'the video?',
    'my voice note',
  ])('is true for "%s"', (t) => expect(pointsAtFile(t)).toBe(true));
  it.each([
    'Can you explain that more simply?',
    'And what about Australia?',
    'tell me more',
  ])('is false for "%s"', (t) => expect(pointsAtFile(t)).toBe(false));
});

describe('pointsAtFile with the chat file names', () => {
  const names = [
    'qa-cinderpine-lease.pdf',
    'qa-cafe-receipt.jpg',
    'Harbour Lights - The Wavecrest.md',
  ];
  it.each([
    'Back to the lease: are dogs allowed?',
    'what was on the receipt',
    'tell me about Harbour Lights',
    'the leases',
  ])('is true for "%s"', (t) => expect(pointsAtFile(t, names)).toBe(true));
  it.each([
    'Can you explain that a bit more simply?',
    'Who is the tenant?',
    'What is a quokka?',
  ])('is false for "%s"', (t) => expect(pointsAtFile(t, names)).toBe(false));
  it('ignores the extension and short words', () => {
    expect(pointsAtFile('is it a pdf', names)).toBe(true); // "pdf" is a file word
    expect(pointsAtFile('the jpg one', ['a.jpg'])).toBe(false);
  });
});
