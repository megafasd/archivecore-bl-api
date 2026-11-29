import { createServer, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type AppConfig, loadConfig } from 'src/app/common/configs/app.config';
import { describeTone, OllamaService, parseChatLine } from './ollama.service';

describe('describeTone', () => {
  it('adds nothing for a neutral, unemotional passage', () => {
    expect(describeTone({ sentiment: 'neutral', emotion: 'none' })).toBe('');
    expect(describeTone({ sentiment: 'neutral', emotion: 'calm' })).toBe('');
  });

  it('names sentiment and emotion when they stand out', () => {
    expect(describeTone({ sentiment: 'negative', emotion: 'frustrated' })).toBe(
      'Tone: negative, frustrated',
    );
    expect(describeTone({ sentiment: 'neutral', emotion: 'confused' })).toBe(
      'Tone: neutral, confused',
    );
  });

  it('keeps a clear sentiment even without an emotion', () => {
    expect(describeTone({ sentiment: 'positive', emotion: 'none' })).toBe(
      'Tone: positive',
    );
  });
});

describe('parseChatLine', () => {
  it('turns NDJSON lines into token and done events', () => {
    expect([
      ...parseChatLine('{"message":{"content":"Hi"},"done":false}'),
    ]).toEqual([{ type: 'token', text: 'Hi' }]);
    expect([
      ...parseChatLine('{"done":true,"prompt_eval_count":12,"eval_count":3}'),
    ]).toEqual([{ type: 'done', promptTokens: 12, completionTokens: 3 }]);
    expect([...parseChatLine('   ')]).toEqual([]);
  });

  it('throws an error line', () => {
    expect(() => [
      ...parseChatLine('{"error":"model not found","done":false}'),
    ]).toThrow('Ollama: model not found');
  });
});

describe('OllamaService timeouts', () => {
  let server: Server;
  let url: string;
  /** What the fake Ollama does with each request. */
  let handler: (res: ServerResponse) => void;

  beforeAll(async () => {
    server = createServer((_req, res) => handler(res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const service = (over: Partial<AppConfig> = {}) =>
    new OllamaService({ ...loadConfig({}), ollamaUrl: url, ...over });

  it('gives up on a request that gets no reply', async () => {
    handler = () => undefined; // never answers
    await expect(service({ ollamaTimeoutMs: 100 }).version()).rejects.toThrow(
      '/api/version: no reply in 0.1 s',
    );
  });

  it('gives up on an answer stream that goes silent, keeping what came before', async () => {
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('{"message":{"content":"Hel"},"done":false}\n');
      // ...and then nothing.
    };
    const tokens: string[] = [];
    const run = async () => {
      for await (const e of service({ ollamaStreamIdleMs: 150 }).chatStream(
        [],
      )) {
        if (e.type === 'token') tokens.push(e.text);
      }
    };
    await expect(run()).rejects.toThrow('Ollama sent nothing for 0.15 s');
    expect(tokens).toEqual(['Hel']);
  });

  it('reports a client abort as an abort, not as a stall', async () => {
    handler = (res) => {
      res.writeHead(200);
      res.write('{"message":{"content":"a"},"done":false}\n');
    };
    const abort = new AbortController();
    const run = async () => {
      for await (const e of service({ ollamaStreamIdleMs: 5000 }).chatStream(
        [],
        abort.signal,
      )) {
        if (e.type === 'token') abort.abort();
      }
    };
    await expect(run()).rejects.not.toThrow(/sent nothing/);
  });

  it('reads a last line that has no trailing newline', async () => {
    handler = (res) => {
      res.end(
        '{"message":{"content":"x"},"done":false}\n{"done":true,"prompt_eval_count":1,"eval_count":1}',
      );
    };
    const events = [];
    for await (const e of service().chatStream([])) events.push(e);
    expect(events).toEqual([
      { type: 'token', text: 'x' },
      { type: 'done', promptTokens: 1, completionTokens: 1 },
    ]);
  });
});
