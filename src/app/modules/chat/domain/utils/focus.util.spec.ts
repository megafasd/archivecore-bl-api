import { mergeWithFocus, parseCondensed, recentSentFiles } from './focus.util';

const hit = (id: string, similarity: number) => ({ chunk: { id }, similarity });

describe('mergeWithFocus', () => {
  it('puts in-scope chunks first and lets them skip the cutoff', () => {
    const ordinary = [hit('lib-1', 0.6), hit('song-1', 0.4), hit('lib-2', 0.3)];
    const focus = [hit('song-1', 0.4), hit('song-2', 0.29)];
    const m = mergeWithFocus(ordinary, focus, 0.45);
    expect(m.relevant.map((h) => h.chunk.id)).toEqual([
      'song-1',
      'song-2',
      'lib-1',
    ]);
    expect([...m.focusIds]).toEqual(['song-1', 'song-2']);
  });

  it('lists every hit once for the retrieval panel', () => {
    const m = mergeWithFocus(
      [hit('a', 0.5), hit('b', 0.2)],
      [hit('b', 0.2)],
      0.45,
    );
    expect(m.all.map((h) => h.chunk.id)).toEqual(['b', 'a']);
  });

  it('is the plain cutoff when no file is in scope', () => {
    const m = mergeWithFocus([hit('a', 0.5), hit('b', 0.44)], [], 0.45);
    expect(m.relevant.map((h) => h.chunk.id)).toEqual(['a']);
    expect(m.focusIds.size).toBe(0);
  });
});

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
    });
    expect(
      parseCondensed('{"file":"handbook.md"}', 'latest message', files),
    ).toMatchObject({ query: 'latest message', fileId: 'd1' });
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
