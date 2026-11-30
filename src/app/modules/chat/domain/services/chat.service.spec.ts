import { ConflictException, NotFoundException } from '@nestjs/common';
import { Document } from 'src/app/common-proto/messages/domain_knowledge/document/document_entities';
import { loadConfig } from 'src/app/common/configs/app.config';
import { StorageService } from 'src/app/common/services/storage.service';
import { OllamaService } from 'src/app/modules/ai/domain/services/ollama.service';
import { RerankerService } from 'src/app/modules/ai/domain/services/reranker.service';
import { IChunkService } from 'src/app/modules/chunk/domain/interfaces/chunk-service.interface';
import { IConversationService } from 'src/app/modules/conversation/domain/interfaces/conversation-service.interface';
import { IMessageService } from 'src/app/modules/conversation/domain/interfaces/message-service.interface';
import { IDocumentService } from 'src/app/modules/document/domain/interfaces/document-service.interface';
import type { AnswerEvent } from '../types/answer-event.types';
import { NO_CONTEXT_NOTE } from '../utils/prompt-builder.util';
import {
  CONVERSATION_SUGGESTIONS_PROMPT,
  SUGGESTIONS_PROMPT,
} from '../utils/suggestions.util';
import { ChatService } from './chat.service';

const CONV = 'c1';
const doc = (id: string, status: string, conversationId = CONV) =>
  ({ id, filename: `${id}.mp3`, status, conversationId }) as Document;

describe('ChatService.assertAttachmentsReady', () => {
  let docs: Record<string, Document>;
  let service: ChatService;

  beforeEach(() => {
    docs = {};
    const documentService = {
      getDocument: jest.fn((id: string) =>
        docs[id]
          ? Promise.resolve(docs[id])
          : Promise.reject(new NotFoundException()),
      ),
    };
    service = new ChatService(
      loadConfig({}),
      documentService as unknown as IDocumentService,
      {} as IChunkService,
      {} as IConversationService,
      {} as IMessageService,
      {} as OllamaService,
      {} as StorageService,
      {} as RerankerService,
    );
  });

  it('passes when every attachment is ready or failed', async () => {
    docs = { a: doc('a', 'ready'), b: doc('b', 'failed') };
    await expect(
      service.assertAttachmentsReady(CONV, ['a', 'b']),
    ).resolves.toBeUndefined();
  });

  it('refuses while an attachment is still processing, naming it', async () => {
    docs = { a: doc('a', 'ready'), b: doc('b', 'transcribing') };
    const err = await service
      .assertAttachmentsReady(CONV, ['a', 'b'])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as Error).message).toContain('b.mp3 (transcribing)');
  });

  it("ignores unknown ids and other chats' files, as answer() does", async () => {
    docs = { x: doc('x', 'queued', 'other') };
    await expect(
      service.assertAttachmentsReady(CONV, ['x', 'missing']),
    ).resolves.toBeUndefined();
  });
});

describe('ChatService.answer', () => {
  const LIB = 'lib-doc';
  const chunkHit = (
    id: string,
    content: string,
    similarity: number,
    textRank = 0,
  ) => ({
    chunk: {
      id,
      documentId: LIB,
      chunkIndex: 0,
      content,
      tokenCount: 10,
      startMs: -1,
      endMs: -1,
      framePath: '',
      embeddingDim: 2,
      embeddingPreview: [],
      edited: false,
      page: 0,
    },
    filename: 'song.txt',
    modality: 'text',
    similarity,
    vectorRank: 1,
    textRank,
    rrfScore: 0.01,
    note: '',
  });

  const setup = (
    over: {
      rerank?: number[] | null;
      search?: jest.Mock;
      docs?: Partial<Document>[];
      /** This chat's attachments. */
      attached?: Partial<Document>[];
      getDocument?: jest.Mock;
      /** The router's route (default "content"). */
      route?: string;
      /** Turns follow-up suggestions on; the model replies with these. */
      suggestions?: string[];
      /** Earlier messages of the chat. */
      past?: object[];
      /** The file the router picks (default "none"). */
      routerFile?: string;
      /** What the router says the message refers to (default "new_question"). */
      refersTo?: string;
      /** The answer the model streams (default "Hello [1]"). */
      answerText?: string;
      /** The file-by-file check's reply, given its prompt (default: no). */
      fileCheck?: (prompt: string) => { answers: boolean; quote: string };
      /** P(yes) the two familiarity probes return, in call order (default: none). */
      familiarity?: number[];
    } = {},
  ) => {
    const created: { role: string; content: string }[] = [];
    let streamed: { content: string }[] = [];
    const messageService = {
      listMessages: jest.fn().mockResolvedValue(over.past ?? []),
      createMessage: jest.fn((m: { role: string; content: string }) => {
        created.push(m);
        return Promise.resolve({
          ...m,
          id: `m${created.length}`,
          citationsJson: '[]',
          attachmentsJson: '[]',
        });
      }),
    };
    const chunkService = {
      listChunks: jest.fn().mockResolvedValue([
        {
          content:
            'Project Lanternfish has a budget of 4.6 million dollars, led by Captain Imogen Reyes.',
        },
      ]),
      listOverrides: jest.fn().mockResolvedValue([
        {
          id: 'o1',
          chunkId: 'k1',
          conversationId: CONV,
          before: 'top of my lip',
          after: 'top of my mind',
          createdAt: '',
        },
      ]),
      searchChunks:
        over.search ??
        jest
          .fn()
          .mockResolvedValue([
            chunkHit('k1', 'It was on the top of my lip.', 0.6),
            chunkHit('k2', 'Codename HERON-42.', 0.3, 1),
            chunkHit('k3', 'unrelated', 0.2),
          ]),
    };
    const ollama = {
      // The router, or (for a suggestions prompt) the follow-ups.
      complete: jest.fn((messages: { content: string }[]) =>
        Promise.resolve(
          messages[0].content.startsWith('Suggest')
            ? JSON.stringify({ suggestions: over.suggestions ?? [] })
            : messages[0].content.startsWith('You check one file')
              ? JSON.stringify(
                  over.fileCheck?.(messages[1].content) ?? {
                    answers: false,
                    quote: '',
                  },
                )
              : JSON.stringify({
                  route: over.route ?? 'content',
                  corrects_file: false,
                  wrong: '',
                  right: '',
                  fact: '',
                  query: 'q',
                  file: over.routerFile ?? 'none',
                  refers_to: over.refersTo ?? 'new_question',
                }),
        ),
      ),
      embedQuery: jest.fn().mockResolvedValue([0.1, 0.2]),
      firstTokenCandidates: jest.fn((prompt: string) => {
        const aware = prompt.startsWith('A file');
        const p =
          over.familiarity?.[aware ? 2 : prompt.startsWith('Is this') ? 0 : 1];
        const [yes, no] = aware ? ['B', 'A'] : ['Yes', 'No'];
        return Promise.resolve(
          p === undefined
            ? []
            : [
                { token: yes, logprob: Math.log(p) },
                { token: no, logprob: Math.log(1 - p) },
              ],
        );
      }),
      // One direction per distinct text: only a repeated text is a duplicate.
      embedDocuments: jest.fn((texts: string[]) =>
        Promise.resolve(
          texts.map((t) => {
            const v = new Array<number>(97).fill(0);
            v[[...t].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 97, 7)] =
              1;
            return v;
          }),
        ),
      ),
      chatStream: jest.fn(async function* (messages: { content: string }[]) {
        streamed = messages;
        yield { type: 'token', text: over.answerText ?? 'Hello [1]' };
        yield { type: 'done', promptTokens: 100, completionTokens: 2 };
      }),
    };
    const reranker = {
      enabled: over.rerank !== undefined,
      rerank: jest.fn().mockResolvedValue(over.rerank ?? null),
    };
    const config = {
      ...loadConfig({}),
      suggestionsEnabled: over.suggestions !== undefined,
    };
    const service = new ChatService(
      config,
      {
        listDocuments: jest.fn((f: { scope: string }) =>
          Promise.resolve(
            f.scope === 'library' ? (over.docs ?? []) : (over.attached ?? []),
          ),
        ),
        getDocument: over.getDocument ?? jest.fn(),
      } as unknown as IDocumentService,
      chunkService as unknown as IChunkService,
      { renameConversation: jest.fn() } as unknown as IConversationService,
      messageService as unknown as IMessageService,
      ollama as unknown as OllamaService,
      {} as StorageService,
      reranker as unknown as RerankerService,
    );
    const run = async (
      signal = new AbortController().signal,
      question = 'what is on top of my mind?',
      attachmentIds: string[] = [],
    ) => {
      const events: AnswerEvent[] = [];
      for await (const e of service.answer(
        CONV,
        question,
        signal,
        attachmentIds,
      ))
        events.push(e);
      return events;
    };
    return {
      service,
      run,
      created,
      ollama,
      chunkService,
      reranker,
      prompt: () => streamed.at(-1)!.content,
      /** Every message sent to the model: system, history, question. */
      sent: () => streamed,
    };
  };

  it('saves nothing when retrieval fails, so the chat keeps no unanswered question', async () => {
    const t = setup({
      search: jest.fn().mockRejectedValue(new Error('search down')),
    });
    await expect(t.run()).rejects.toThrow('search down');
    expect(t.created).toEqual([]);
  });

  it('saves the question after retrieval, then the answer', async () => {
    const t = setup();
    await t.run();
    expect(t.created.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('reads this chat’s overrides into the excerpts and searches the stored wording too', async () => {
    const t = setup();
    const events = await t.run();
    expect(t.prompt()).toContain('It was on the top of my mind.');
    expect(t.prompt()).toContain('(wording corrected by the user)');
    // Re-querying: the keyword half also looks for the misheard words.
    const queryTexts = t.chunkService.searchChunks.mock.calls.map(
      ([request]) => (request as { queryText: string }).queryText,
    );
    expect(queryTexts.some((q) => q.includes('top of my lip'))).toBe(true);
    const retrieval = events.find((e) => e.event === 'retrieval')!.data;
    expect(retrieval.hits.find((h) => h.chunkId === 'k1')).toMatchObject({
      overridden: true,
      keptBy: 'similarity',
    });
  });

  it('without a reranker, keeps a top keyword match under the cosine cutoff when it holds the asked-for code', async () => {
    const t = setup();
    const events = await t.run(undefined, 'what is HERON-42?');
    const retrieval = events.find((e) => e.event === 'retrieval')!.data;
    expect(retrieval.rerankThreshold).toBeNull();
    expect(retrieval.hits.find((h) => h.chunkId === 'k2')).toMatchObject({
      keptBy: 'keyword',
      reason: 'used',
    });
    expect(retrieval.hits.find((h) => h.chunkId === 'k3')).toMatchObject({
      keptBy: null,
      reason: 'below-threshold',
    });
  });

  it('without a reranker, does not keep a keyword match on ordinary words alone', async () => {
    const t = setup();
    const events = await t.run(undefined, 'what does the codename mean?');
    const retrieval = events.find((e) => e.event === 'retrieval')!.data;
    expect(retrieval.hits.find((h) => h.chunkId === 'k2')).toMatchObject({
      keptBy: null,
      reason: 'below-threshold',
    });
  });

  it('with reranker scores, keeps and orders by them instead', async () => {
    const t = setup({ rerank: [0.05, 0.9, 0.4] });
    const events = await t.run();
    // Scored as embedded (file name first), with this chat's override applied.
    expect(t.reranker.rerank).toHaveBeenCalledWith(expect.any(String), [
      'File: song.txt\nIt was on the top of my mind.',
      'File: song.txt\nCodename HERON-42.',
      'File: song.txt\nunrelated',
    ]);
    const retrieval = events.find((e) => e.event === 'retrieval')!.data;
    expect(
      retrieval.hits.filter((h) => h.n !== null).map((h) => h.chunkId),
    ).toEqual(['k2', 'k3']);
    expect(retrieval.hits.find((h) => h.chunkId === 'k1')).toMatchObject({
      rerankScore: 0.05,
      reason: 'below-threshold',
    });
  });

  it('with no excerpt, says which files mention the question’s names instead of "nothing is relevant"', async () => {
    // A name, not a code: a chunk holding a code would be kept (keyword rule).
    const t = setup({ rerank: [0.01, 0.01, 0.01] });
    const events = await t.run(
      new AbortController().signal,
      'Who leads the Heron project?',
    );
    const retrieval = events.find((e) => e.event === 'retrieval')!.data;
    expect(retrieval.hits.every((h) => h.n === null)).toBe(true);
    expect(retrieval.mentions).toEqual([
      { filename: 'song.txt', terms: ['Heron'] },
    ]);
    expect(t.prompt()).toContain(
      '(Of the user’s files, song.txt mentions Heron, but none of what was found for this question answers it.',
    );
    expect(t.prompt()).not.toContain(NO_CONTEXT_NOTE);
  });

  it('answers from general knowledge when both probes say the question is general', async () => {
    const t = setup({ rerank: [0.01, 0.01, 0.01], familiarity: [0.94, 0.95] });
    const events = await t.run(
      new AbortController().signal,
      'Tell me about the Heron bird.',
    );
    expect(t.ollama.firstTokenCandidates).toHaveBeenCalledTimes(3);
    expect(events.find((e) => e.event === 'retrieval')!.data.mentions).toEqual(
      [],
    );
    expect(t.prompt()).toContain(NO_CONTEXT_NOTE);
  });

  describe('a word of a file name is the only link to the file', () => {
    const quokka = {
      id: 'q1',
      filename: 'quokka-kitchen.mov',
      conversationId: CONV,
      scope: 'conversation',
      status: 'ready',
      modality: 'video',
      chunkCount: 1,
      createdAt: '2026-11-29T00:00:00Z',
      error: '',
    };

    it('answers as general knowledge when both probes say so', async () => {
      const t = setup({ attached: [quokka], familiarity: [0.94, 0.95] });
      const events = await t.run(
        new AbortController().signal,
        'What is a quokka, the animal?',
      );
      expect(events.find((e) => e.event === 'retrieval')!.data.route).toBe(
        'general',
      );
      expect(t.chunkService.searchChunks).not.toHaveBeenCalled();
    });

    it('with the file in view, answers a general question about the word as general', async () => {
      const lantern = {
        ...quokka,
        id: 'l1',
        filename: 'lanternfish-briefing.mp4',
      };
      const t = setup({ attached: [lantern], familiarity: [0.85, 0.46, 0.93] });
      const events = await t.run(
        new AbortController().signal,
        'What do real lanternfish eat?',
      );
      expect(t.chunkService.listChunks).toHaveBeenCalledWith('l1');
      expect(events.find((e) => e.event === 'retrieval')!.data.route).toBe(
        'general',
      );
    });

    it('with the file in view, stays on the file for a question about it', async () => {
      const lantern = {
        ...quokka,
        id: 'l1',
        filename: 'lanternfish-briefing.mp4',
      };
      const t = setup({ attached: [lantern], familiarity: [0.16, 0.21, 0.66] });
      await t.run(
        new AbortController().signal,
        'What is the lanternfish project deadline?',
      );
      expect(t.chunkService.searchChunks).toHaveBeenCalled();
    });

    it('stays on the file when a probe is unsure', async () => {
      const t = setup({ attached: [quokka], familiarity: [0.26, 0.09] });
      await t.run(
        new AbortController().signal,
        'What is the special at the quokka kitchen?',
      );
      expect(t.chunkService.searchChunks).toHaveBeenCalled();
    });

    it('does not probe when the message says which file ("the video")', async () => {
      const t = setup({ attached: [quokka], familiarity: [0.94, 0.95] });
      await t.run(
        new AbortController().signal,
        'What is a quokka in the video?',
      );
      expect(t.ollama.firstTokenCandidates).not.toHaveBeenCalled();
    });
  });

  it('keeps the mention when either probe is unsure', async () => {
    const t = setup({ rerank: [0.01, 0.01, 0.01], familiarity: [0.76, 0.34] });
    await t.run(new AbortController().signal, 'Who leads the Heron project?');
    expect(t.prompt()).toContain('song.txt mentions Heron');
  });

  it('a name held in passing (reranker score below the floor) is no mention', async () => {
    // "Heron" is in the chunk, but the reranker found it irrelevant (an address line).
    const t = setup({ rerank: [0.00001, 0.00001, 0.00001] });
    const events = await t.run(
      new AbortController().signal,
      'Who leads the Heron project?',
    );
    expect(events.find((e) => e.event === 'retrieval')!.data.mentions).toEqual(
      [],
    );
    expect(t.prompt()).toContain(NO_CONTEXT_NOTE);
    expect(t.prompt()).not.toContain('Of the user’s files');
  });

  it('with the reranker off there is no evidence, so no mention', async () => {
    // Reranker enabled but unavailable (no scores): the cutoffs decide, and
    // this hit (similarity 0.2, no keyword rank) passes none of them.
    const t = setup({
      rerank: null,
      search: jest
        .fn()
        .mockResolvedValue([chunkHit('k9', 'The Heron wing is closed.', 0.2)]),
    });
    const events = await t.run(
      new AbortController().signal,
      'Who leads the Heron project?',
    );
    const retrieval = events.find((e) => e.event === 'retrieval')!.data;
    expect(retrieval.hits.every((h) => h.n === null)).toBe(true);
    expect(retrieval.mentions).toEqual([]);
    expect(t.prompt()).toContain(NO_CONTEXT_NOTE);
  });

  it('with no excerpt and no mention, keeps "nothing is relevant"', async () => {
    const t = setup({ rerank: [0.01, 0.01, 0.01] });
    const events = await t.run(
      new AbortController().signal,
      'Who leads the Kessrow project?',
    );
    expect(events.find((e) => e.event === 'retrieval')!.data.mentions).toEqual(
      [],
    );
    expect(t.prompt()).toContain(NO_CONTEXT_NOTE);
  });

  it('lists no mentions when an excerpt goes in', async () => {
    const t = setup({ rerank: [0.9, 0.01, 0.01] });
    const events = await t.run(
      new AbortController().signal,
      'Who leads the HERON-42 project?',
    );
    expect(events.find((e) => e.event === 'retrieval')!.data.mentions).toEqual(
      [],
    );
  });

  it('gives each of two named songs its own chunks, by title alone, interleaved', async () => {
    const song = (id: string, filename: string, chunkCount: number) => ({
      id,
      filename,
      chunkCount,
      status: 'ready',
      scope: 'library',
      modality: 'audio',
      createdAt: '2026-11-29T00:00:00Z',
    });
    const hitsOf = (doc: string, filename: string) =>
      [1, 2, 3].map((n) => ({
        ...chunkHit(`${doc}-${n}`, `${filename} line ${n}`, 0.3),
        chunk: {
          ...chunkHit('', '', 0).chunk,
          id: `${doc}-${n}`,
          documentId: doc,
        },
        filename,
      }));
    const search = jest.fn((q: { documentIds: string[]; topK: number }) =>
      Promise.resolve(
        q.documentIds.length === 1
          ? q.documentIds[0] === 'ml'
            ? hitsOf('ml', 'Paper Lantern.mp3')
            : hitsOf('et', 'Quiet Harbor - The Tidewells.mp3')
          : [],
      ),
    );
    const t = setup({
      rerank: [],
      search,
      docs: [
        song('ml', 'Paper Lantern.mp3', 9),
        song('et', 'Quiet Harbor - The Tidewells.mp3', 17),
      ],
    });
    const events = await t.run(
      new AbortController().signal,
      'Compare the songs Paper Lantern and Quiet Harbor.',
    );
    // One search per song, each for its own FOCUS_TOP_K (3).
    const perFile = search.mock.calls
      .map(([q]) => q)
      .filter((q) => q.documentIds.length === 1);
    expect(perFile.map((q) => [q.documentIds[0], q.topK]).sort()).toEqual([
      ['et', 3],
      ['ml', 3],
    ]);
    // In the prompt the songs alternate (whichever was named first leads).
    const used = events
      .find((e) => e.event === 'retrieval')!
      .data.hits.filter((h) => h.n !== null)
      .map((h) => h.chunkId);
    const [a, b] = [used[0].split('-')[0], used[1].split('-')[0]];
    expect(a).not.toBe(b);
    expect(used).toEqual([1, 2, 3].flatMap((n) => [`${a}-${n}`, `${b}-${n}`]));
  });

  it('with the reranker on, keeps the chunk holding a code the question names', async () => {
    const t = setup({ rerank: [0.01, 0.01, 0.01] });
    const events = await t.run(
      new AbortController().signal,
      'Who leads the HERON-42 project?',
    );
    const retrieval = events.find((e) => e.event === 'retrieval')!.data;
    expect(retrieval.hits.find((h) => h.chunkId === 'k2')).toMatchObject({
      keptBy: 'keyword',
      reason: 'used',
    });
    expect(retrieval.mentions).toEqual([]);
  });

  describe('a photo sent with the message', () => {
    const photo = (id: string, filename: string) => ({
      id,
      filename,
      conversationId: CONV,
      scope: 'conversation',
      status: 'ready',
      modality: 'image',
      chunkCount: 1,
      createdAt: '2026-11-29T00:00:00Z',
      error: '',
    });
    const hitOf = (doc: string, filename: string) => ({
      ...chunkHit(`${doc}-1`, `On screen: ${filename}`, 0.6),
      chunk: {
        ...chunkHit('', '', 0).chunk,
        id: `${doc}-1`,
        documentId: doc,
      },
      filename,
    });
    const earlierA = photo('a', 'PHOTO_A.JPG');
    const sentB = photo('b', 'PHOTO_B.JPG');

    it('is offered to the router first, marked as sent with the latest message', async () => {
      const t = setup({
        attached: [earlierA, sentB],
        getDocument: jest.fn().mockResolvedValue(sentB),
      });
      await t.run(
        new AbortController().signal,
        'which song fits this picture',
        ['b'],
      );
      const [[messages]] = t.ollama.complete.mock.calls as [
        { content: string }[],
      ][];
      const routerInput = messages[1].content;
      expect(routerInput).toContain(
        '- PHOTO_B.JPG (sent with the latest message)',
      );
    });

    it("leaves this chat's other attachments out of the search", async () => {
      const search = jest.fn((q: { documentIds: string[] }) =>
        Promise.resolve(
          q.documentIds.length === 1
            ? [
                hitOf(
                  q.documentIds[0],
                  q.documentIds[0] === 'b' ? 'PHOTO_B.JPG' : 'PHOTO_A.JPG',
                ),
              ]
            : [hitOf('a', 'PHOTO_A.JPG'), hitOf('lib', 'Paper Lantern.mp3')],
        ),
      );
      const t = setup({
        rerank: [0.9, 0.9],
        search,
        attached: [earlierA, sentB],
        getDocument: jest.fn().mockResolvedValue(sentB),
      });
      const events = await t.run(
        new AbortController().signal,
        'which song fits this picture',
        ['b'],
      );
      const used = events
        .find((e) => e.event === 'retrieval')!
        .data.hits.filter((h) => h.n !== null)
        .map((h) => h.filename);
      expect(used).toContain('PHOTO_B.JPG');
      expect(used).toContain('Paper Lantern.mp3');
      expect(used).not.toContain('PHOTO_A.JPG');
    });
  });

  describe('a follow-up right after a general-knowledge answer', () => {
    const ferry = {
      id: 'f1',
      filename: 'ferry.mp3',
      conversationId: CONV,
      scope: 'conversation',
      status: 'ready',
      modality: 'audio',
      chunkCount: 1,
      createdAt: '2026-11-29T00:00:00Z',
      error: '',
    };
    const msg = (
      role: string,
      content: string,
      citations: object[] = [],
      attachments: object[] = [],
    ) => ({
      id: `${role}-${content.length}`,
      conversationId: CONV,
      role,
      content,
      citationsJson: JSON.stringify(citations),
      attachmentsJson: JSON.stringify(attachments),
    });
    const sent = [
      { documentId: 'f1', filename: 'ferry.mp3', modality: 'audio' },
    ];
    const fileAnswer = msg('assistant', 'The ferry leaves at 6:40 [1].', [
      { n: 1, documentId: 'f1', cited: true },
    ]);
    const general = [
      msg('user', 'What is this recording about?', [], sent),
      fileAnswer,
      msg('user', 'What is the chemical symbol for gold?'),
      msg('assistant', 'The chemical symbol for gold is Au.'),
    ];
    const focusSearched = (t: { chunkService: { searchChunks: jest.Mock } }) =>
      (
        t.chunkService.searchChunks.mock.calls as [{ documentIds: string[] }][]
      ).some(([q]) => q.documentIds.length === 1 && q.documentIds[0] === 'f1');
    const routerInput = (t: { ollama: { complete: jest.Mock } }) =>
      (t.ollama.complete.mock.calls[0] as [{ content: string }[]])[0][1]
        .content;

    it('marks that answer for the router', async () => {
      const t = setup({ attached: [ferry], past: general });
      await t.run(
        new AbortController().signal,
        'Can you explain that more simply?',
      );
      expect(routerInput(t)).toContain(
        'Assistant (general knowledge, no files used): The chemical symbol for gold is Au.',
      );
    });

    it('does not force the file the router picks for "that"', async () => {
      const t = setup({
        attached: [ferry],
        past: general,
        routerFile: 'ferry.mp3',
      });
      await t.run(
        new AbortController().signal,
        'Can you explain that more simply?',
      );
      expect(focusSearched(t)).toBe(false);
    });

    const lib = {
      id: 'lib1',
      filename: 'statement.pdf',
      scope: 'library',
      status: 'ready',
      modality: 'text',
      chunkCount: 3,
      createdAt: '2026-11-29T00:00:00Z',
      error: '',
    };
    const hitIn = (doc: string, filename: string) => ({
      ...chunkHit(`${doc}-1`, `text of ${filename}`, 0.9),
      chunk: { ...chunkHit('', '', 0).chunk, id: `${doc}-1`, documentId: doc },
      filename,
    });
    const usedFiles = (events: AnswerEvent[]) =>
      events
        .find((e) => e.event === 'retrieval')!
        .data.hits.filter((h) => h.n !== null)
        .map((h) => h.filename);

    it('answers "explain that" about the general answer as general, with no search', async () => {
      const t = setup({
        attached: [ferry],
        docs: [lib],
        past: general,
        routerFile: 'ferry.mp3',
        refersTo: 'previous_answer',
      });
      const events = await t.run(
        new AbortController().signal,
        'Can you explain that more simply?',
      );
      expect(t.chunkService.searchChunks).not.toHaveBeenCalled();
      expect(events.find((e) => e.event === 'retrieval')!.data.route).toBe(
        'general',
      );
    });

    it('searches this chat’s files but not the library when it refers to a file', async () => {
      const t = setup({
        attached: [ferry],
        docs: [lib],
        past: general,
        refersTo: 'file',
        search: jest
          .fn()
          .mockResolvedValue([
            hitIn('f1', 'ferry.mp3'),
            hitIn('lib1', 'statement.pdf'),
          ]),
      });
      const events = await t.run(
        new AbortController().signal,
        'Who is the captain?',
      );
      expect(usedFiles(events)).toContain('ferry.mp3');
      expect(usedFiles(events)).not.toContain('statement.pdf');
    });

    it('searches the library as before for a new question', async () => {
      const t = setup({
        attached: [ferry],
        docs: [lib],
        past: general,
        refersTo: 'new_question',
        search: jest
          .fn()
          .mockResolvedValue([
            hitIn('f1', 'ferry.mp3'),
            hitIn('lib1', 'statement.pdf'),
          ]),
      });
      const events = await t.run(
        new AbortController().signal,
        'Who leads Project Pelican?',
      );
      expect(usedFiles(events)).toContain('statement.pdf');
    });

    it('ignores the referent outside a loose follow-up (the last answer used a file)', async () => {
      const t = setup({
        attached: [ferry],
        docs: [lib],
        past: [
          msg('user', 'What is this recording about?', [], sent),
          fileAnswer,
        ],
        refersTo: 'previous_answer',
      });
      const events = await t.run(
        new AbortController().signal,
        'Can you explain that more simply?',
      );
      expect(t.chunkService.searchChunks).toHaveBeenCalled();
      expect(events.find((e) => e.event === 'retrieval')!.data.route).toBe(
        'content',
      );
    });

    it('keeps the pick when the message points at a file', async () => {
      const t = setup({
        attached: [ferry],
        past: general,
        routerFile: 'ferry.mp3',
      });
      await t.run(
        new AbortController().signal,
        'And in the recording, who is the captain?',
      );
      expect(focusSearched(t)).toBe(true);
    });

    it('keeps the pick when the last answer used the file', async () => {
      const t = setup({
        attached: [ferry],
        past: [
          msg('user', 'What is this recording about?', [], sent),
          fileAnswer,
        ],
        routerFile: 'ferry.mp3',
      });
      await t.run(new AbortController().signal, 'And who is the captain?');
      expect(focusSearched(t)).toBe(true);
      expect(routerInput(t)).not.toContain('general knowledge, no files used');
    });

    it('keeps the pick after a list of the shared items (no citations, but names them)', async () => {
      const t = setup({
        attached: [ferry],
        past: [
          msg('user', 'What is this recording about?', [], sent),
          fileAnswer,
          msg('user', 'What files do I have?'),
          msg('assistant', 'You have shared ferry.mp3.'),
        ],
        routerFile: 'ferry.mp3',
      });
      await t.run(new AbortController().signal, 'Summarize it');
      expect(focusSearched(t)).toBe(true);
    });
  });

  describe('an answer that wrote no [n]', () => {
    const hits = () =>
      jest
        .fn()
        .mockResolvedValue([
          chunkHit('k1', 'Monthly rent: 1,985 dollars, due on the 3rd', 0.9),
          chunkHit('k2', 'Codename HERON-42 for the launch', 0.9),
        ]);
    const citedOf = (t: { created: { role: string }[] }) =>
      (
        JSON.parse(
          (t.created.at(-1) as unknown as { citationsJson: string })
            .citationsJson,
        ) as { n: number; cited: boolean; snippet: string }[]
      )
        .filter((c) => c.cited)
        .map((c) => c.snippet);

    it('marks cited the chunks whose numbers or names it repeats', async () => {
      const t = setup({
        search: hits(),
        answerText: 'The rent is 1,985 dollars.',
      });
      await t.run();
      expect(citedOf(t)).toEqual([
        'Monthly rent: 1,985 dollars, due on the 3rd',
      ]);
    });

    it('marks nothing when it repeats none (the UI then shows them all)', async () => {
      const t = setup({ search: hits(), answerText: 'I am not sure.' });
      await t.run();
      expect(citedOf(t)).toEqual([]);
    });

    it('leaves an answer that cites something as it is', async () => {
      const t = setup({
        search: hits(),
        answerText: 'Codename HERON-42 [2]; rent 1,985.',
      });
      await t.run();
      expect(citedOf(t)).toEqual(['Codename HERON-42 for the launch']);
    });
  });

  describe('history in the prompt', () => {
    const turn = (role: string, content: string) => ({
      id: `${role}-${content}`,
      conversationId: CONV,
      role,
      content,
      citationsJson: '[]',
      attachmentsJson: '[]',
    });
    const past = [
      turn('user', 'What is in my recipe?'),
      turn('assistant', 'A stew with juniper salt.'),
      turn('user', 'What is 15% of 80?'),
      turn('assistant', '12.'),
    ];
    const none = () => jest.fn().mockResolvedValue([]);

    it('a new general question that no file answers gets only the last turn pair', async () => {
      const t = setup({ past, search: none() });
      await t.run(new AbortController().signal, 'What wine pairs with lamb?');
      const sent = t.sent().map((m) => m.content);
      expect(sent).toHaveLength(4); // system, last pair, question
      expect(sent.join(' ')).not.toContain('juniper');
      expect(sent.join(' ')).toContain('15% of 80');
    });

    it('keeps the whole chat when the router says it follows the last answer', async () => {
      const t = setup({ past, search: none(), refersTo: 'previous_answer' });
      await t.run(new AbortController().signal, 'Why?');
      expect(
        t
          .sent()
          .map((m) => m.content)
          .join(' '),
      ).toContain('juniper');
    });

    it('keeps the whole chat when a file answers it', async () => {
      const t = setup({ past });
      await t.run(new AbortController().signal, 'What wine pairs with lamb?');
      expect(
        t
          .sent()
          .map((m) => m.content)
          .join(' '),
      ).toContain('juniper');
    });

    it('answers a question about the chat from the chat, listing the earlier messages', async () => {
      const t = setup({ past });
      const events = await t.run(
        new AbortController().signal,
        'What was the first thing I asked you?',
      );
      expect(t.chunkService.searchChunks).not.toHaveBeenCalled();
      expect(events.find((e) => e.event === 'retrieval')!.data.route).toBe(
        'general',
      );
      const sent = t.sent().map((m) => m.content);
      expect(sent.join(' ')).toContain('juniper');
      expect(t.prompt()).toContain(
        '1. What is in my recipe?\n2. What is 15% of 80?',
      );
      expect(t.prompt()).not.toContain(NO_CONTEXT_NOTE);
    });

    it('a question about a file in the chat is not a question about the chat', async () => {
      const t = setup({
        past,
        attached: [
          {
            id: 'r1',
            filename: 'stew-recipe.md',
            scope: 'conversation',
            status: 'ready',
            modality: 'text',
            chunkCount: 1,
          },
        ],
      });
      await t.run(
        new AbortController().signal,
        'What did you say about the recipe?',
      );
      expect(t.chunkService.searchChunks).toHaveBeenCalled();
    });
  });

  describe('a question across the files sent in this chat', () => {
    const att = (id: string, filename: string) => ({
      id,
      filename,
      conversationId: CONV,
      scope: 'conversation',
      status: 'ready',
      modality: 'audio',
      chunkCount: 1,
      createdAt: '2026-11-29T00:00:00Z',
      error: '',
    });
    const lib = {
      ...att('lib1', 'orchid.mp4'),
      scope: 'library',
      conversationId: '',
    };
    const hitIn = (doc: string, filename: string) => ({
      ...chunkHit(`${doc}-1`, `Captain in ${filename}`, 0.9),
      chunk: {
        ...chunkHit('', `Captain in ${filename}`, 0).chunk,
        id: `${doc}-1`,
        documentId: doc,
      },
      filename,
    });
    const search = () =>
      jest.fn((q: { documentIds: string[] }) =>
        Promise.resolve(
          q.documentIds.length === 1
            ? [hitIn(q.documentIds[0], `${q.documentIds[0]}.mp3`)]
            : [hitIn('lib1', 'orchid.mp4'), hitIn('a', 'a.mp3')],
        ),
      );

    it('searches each of them, leaves the library out, and asks for every match', async () => {
      const t = setup({
        attached: [att('a', 'a.mp3'), att('b', 'b.mp3'), att('c', 'c.mp3')],
        docs: [lib],
        search: search(),
      });
      const events = await t.run(
        new AbortController().signal,
        'Which of them mentions a captain?',
      );
      const focused = (
        t.chunkService.searchChunks.mock.calls as [{ documentIds: string[] }][]
      )
        .filter(([q]) => q.documentIds.length === 1)
        .map(([q]) => q.documentIds[0])
        .sort();
      expect(focused).toEqual(['a', 'b', 'c']);
      const used = events
        .find((e) => e.event === 'retrieval')!
        .data.hits.filter((h) => h.n !== null)
        .map((h) => h.filename);
      expect(used).not.toContain('orchid.mp4');
      expect(t.prompt()).toContain('name every file marked yes');
    });

    it('checks each file on its own and passes on only grounded findings', async () => {
      const t = setup({
        attached: [att('a', 'a.mp3'), att('b', 'b.mp3'), att('c', 'c.mp3')],
        docs: [lib],
        search: search(),
        fileCheck: (prompt) =>
          prompt.includes('File: a.mp3')
            ? { answers: true, quote: 'Captain in a.mp3' }
            : prompt.includes('File: b.mp3')
              ? { answers: true, quote: 'Captain Drizzle steers' }
              : { answers: false, quote: '' },
      });
      await t.run(
        new AbortController().signal,
        'Which of them mentions a captain?',
      );
      expect(t.prompt()).toContain('- a.mp3: yes ("Captain in a.mp3")');
      // An invented quote does not count.
      expect(t.prompt()).toContain('- b.mp3: no');
      expect(t.prompt()).toContain('- c.mp3: no');
    });

    it('is an ordinary question when the chat has only one file', async () => {
      const t = setup({
        attached: [att('a', 'a.mp3')],
        docs: [lib],
        search: search(),
      });
      await t.run(
        new AbortController().signal,
        'Which of them mentions a captain?',
      );
      expect(t.prompt()).not.toContain('name every one');
    });
  });

  it('answers "which file was the video?" from the list of shared items', async () => {
    const t = setup();
    const events = await t.run(
      new AbortController().signal,
      'Which file was the video?',
    );
    expect(events.find((e) => e.event === 'retrieval')!.data.route).toBe(
      'inventory',
    );
    expect(t.chunkService.searchChunks).not.toHaveBeenCalled();
  });

  it('tells the model when a file sent with the message could not be read', async () => {
    const photo = {
      id: 'img1',
      conversationId: CONV,
      filename: 'DSCF0521.JPG',
      modality: 'image',
      status: 'failed',
      error: 'The image could not be converted',
      chunkCount: 0,
    };
    const t = setup({ getDocument: jest.fn().mockResolvedValue(photo) });
    await t.run(new AbortController().signal, 'which song fits this picture?', [
      'img1',
    ]);
    expect(t.prompt()).toContain(
      'The user sent DSCF0521.JPG with this message, but it could not be read (The image could not be converted).',
    );
    expect(t.prompt()).toContain('do not answer as if nothing was sent');
    // Still recorded on the message, so the chat shows what was sent.
    expect(t.created[0]).toMatchObject({ role: 'user' });
  });

  it('says nothing extra when the files sent with the message were read', async () => {
    const t = setup({
      getDocument: jest.fn().mockResolvedValue({
        id: 'n1',
        conversationId: CONV,
        filename: 'notes.txt',
        modality: 'text',
        status: 'ready',
        error: '',
      }),
    });
    await t.run(new AbortController().signal, 'summarize this', ['n1']);
    expect(t.prompt()).not.toContain('could not be read');
  });

  describe('follow-up suggestions', () => {
    const promptOf = (t: { ollama: { complete: jest.Mock } }) => {
      const calls = t.ollama.complete.mock.calls as [{ content: string }[]][];
      return calls
        .map(([m]) => m[0].content)
        .find((c) => c.startsWith('Suggest'));
    };
    const itemsOf = (events: AnswerEvent[]) => {
      const e = events.find((x) => x.event === 'suggestions');
      return e?.event === 'suggestions' ? e.data.items : null;
    };

    it('come from the conversation for a general question (no files)', async () => {
      const t = setup({
        route: 'general',
        suggestions: ['Why was Canberra chosen?', 'What are the main cities?'],
      });
      const events = await t.run(
        undefined,
        'What is the capital of Australia?',
      );
      expect(promptOf(t)).toBe(CONVERSATION_SUGGESTIONS_PROMPT);
      expect(itemsOf(events)).toEqual([
        'Why was Canberra chosen?',
        'What are the main cities?',
      ]);
    });

    it('come from the conversation when a content answer used no files', async () => {
      const t = setup({
        rerank: [0.01, 0.01, 0.01],
        suggestions: ['Why was Canberra chosen?'],
      });
      const events = await t.run(
        undefined,
        'what is the capital of australia?',
      );
      expect(promptOf(t)).toBe(CONVERSATION_SUGGESTIONS_PROMPT);
      expect(itemsOf(events)).toEqual(['Why was Canberra chosen?']);
    });

    it('stay grounded in the files when the answer used them', async () => {
      const t = setup({
        rerank: [0.9, 0.9, 0.9],
        suggestions: ['Who wrote it?'],
      });
      await t.run();
      expect(promptOf(t)).toBe(SUGGESTIONS_PROMPT);
    });

    it('never name a file the chat has not referenced', async () => {
      const t = setup({
        route: 'general',
        suggestions: ['Summarize secret-plans.pdf', 'Why was Canberra chosen?'],
      });
      const events = await t.run(
        undefined,
        'What is the capital of Australia?',
      );
      expect(itemsOf(events)).toEqual(['Why was Canberra chosen?']);
    });

    it('drop follow-ups about files the conversation never used', async () => {
      const t = setup({
        route: 'general',
        suggestions: [
          'How can I help you with your documents?',
          'Do you need help analyzing your data?',
        ],
      });
      const events = await t.run(undefined, 'hello');
      expect(itemsOf(events)).toBeNull();
    });

    it('send nothing when the model suggests nothing (a chat that is only "hello")', async () => {
      const t = setup({ route: 'general', suggestions: [] });
      const events = await t.run(undefined, 'hello');
      expect(itemsOf(events)).toBeNull();
    });
  });

  it('saves the partial answer when the client disconnects mid-stream', async () => {
    const t = setup();
    const abort = new AbortController();
    t.ollama.chatStream.mockImplementation(async function* () {
      yield { type: 'token', text: 'Half an ans' };
      abort.abort();
      throw new Error('aborted');
    });
    const events = await t.run(abort.signal);
    expect(t.created.map((m) => [m.role, m.content])).toEqual([
      ['user', 'what is on top of my mind?'],
      ['assistant', 'Half an ans'],
    ]);
    expect(events.at(-1)!.event).toBe('done');
  });
});
