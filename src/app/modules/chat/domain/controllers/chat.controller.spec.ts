import { ConflictException } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { IConversationService } from 'src/app/modules/conversation/domain/interfaces/conversation-service.interface';
import { IChatService } from '../interfaces/chat-service.interface';
import type { AnswerEvent } from '../types/answer-event.types';
import { ChatController } from './chat.controller';

class FakeResponse extends EventEmitter {
  chunks: string[] = [];
  ended = false;
  writeHead = jest.fn();
  flushHeaders = jest.fn();
  write(s: string) {
    this.chunks.push(s);
    return true;
  }
  end() {
    this.ended = true;
  }
}

const CONV = '0192f3a0-0000-7000-8000-0000000000c1';

describe('ChatController', () => {
  let conversations: { getConversation: jest.Mock };

  beforeEach(() => {
    conversations = { getConversation: jest.fn().mockResolvedValue({}) };
  });

  const controllerWith = (
    answer: IChatService['answer'],
    assertAttachmentsReady: IChatService['assertAttachmentsReady'] = () =>
      Promise.resolve(),
  ) =>
    new ChatController(
      { answer, assertAttachmentsReady },
      conversations as unknown as IConversationService,
    );

  it('refuses before streaming while an attachment is still processing', async () => {
    const res = new FakeResponse();
    const answer = jest.fn();
    await expect(
      controllerWith(answer, () =>
        Promise.reject(new ConflictException('Still processing: a.mp3')),
      ).send(
        CONV,
        {
          content: 'q',
          attachmentIds: ['0192f3a0-0000-7000-8000-0000000000d1'],
          personality: 'neutral',
          applyCorrections: false,
        },
        res as unknown as Response,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(res.writeHead).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it('relays each answer step as one server-sent event', async () => {
    async function* answer(): AsyncGenerator<AnswerEvent> {
      yield { event: 'token', data: { text: 'Hi' } };
      yield { event: 'token', data: { text: '!' } };
    }
    const res = new FakeResponse();
    await controllerWith(answer).send(
      CONV,
      {
        content: 'q',
        attachmentIds: [],
        personality: 'neutral',
        applyCorrections: false,
      },
      res as unknown as Response,
    );
    expect(res.chunks).toEqual([
      'event: token\ndata: {"text":"Hi"}\n\n',
      'event: token\ndata: {"text":"!"}\n\n',
    ]);
    expect(res.ended).toBe(true);
  });

  it('sends an error event when the answer fails', async () => {
    // eslint-disable-next-line require-yield
    async function* answer(): AsyncGenerator<AnswerEvent> {
      throw new Error('ollama down');
    }
    const res = new FakeResponse();
    await controllerWith(answer).send(
      CONV,
      {
        content: 'q',
        attachmentIds: [],
        personality: 'neutral',
        applyCorrections: false,
      },
      res as unknown as Response,
    );
    expect(res.chunks).toEqual([
      'event: error\ndata: {"message":"ollama down"}\n\n',
    ]);
  });

  it('aborts generation when the browser disconnects', async () => {
    let seen: AbortSignal | undefined;
    const res = new FakeResponse();
    async function* answer(
      _c: string,
      _t: string,
      signal: AbortSignal,
    ): AsyncGenerator<AnswerEvent> {
      seen = signal;
      yield { event: 'token', data: { text: 'a' } };
      res.emit('close');
      yield { event: 'token', data: { text: 'b' } };
    }
    await controllerWith(answer).send(
      CONV,
      {
        content: 'q',
        attachmentIds: [],
        personality: 'neutral',
        applyCorrections: false,
      },
      res as unknown as Response,
    );
    expect(seen?.aborted).toBe(true);
    expect(res.chunks).toHaveLength(1);
  });

  it('lets the answer finish after a disconnect, so the partial answer is saved', async () => {
    const res = new FakeResponse();
    let saved = false;
    async function* answer(): AsyncGenerator<AnswerEvent> {
      yield { event: 'token', data: { text: 'a' } };
      res.emit('close'); // the browser goes away mid-answer
      yield { event: 'token', data: { text: 'b' } };
      saved = true; // the step after streaming: persisting the answer
    }
    await controllerWith(answer).send(
      CONV,
      {
        content: 'q',
        attachmentIds: [],
        personality: 'neutral',
        applyCorrections: false,
      },
      res as unknown as Response,
    );
    expect(saved).toBe(true);
    expect(res.chunks).toHaveLength(1); // nothing written after the close
    expect(res.ended).toBe(true);
  });

  it('passes the personality and applyCorrections to the answer', async () => {
    const answer = jest.fn(async function* (): AsyncGenerator<AnswerEvent> {
      yield { event: 'token', data: { text: 'a' } };
    });
    await controllerWith(answer).send(
      CONV,
      {
        content: 'q',
        attachmentIds: [],
        personality: 'edith',
        applyCorrections: true,
      },
      new FakeResponse() as unknown as Response,
    );
    expect(answer).toHaveBeenCalledWith(
      CONV,
      'q',
      expect.any(AbortSignal),
      [],
      'edith',
      true,
    );
  });

  it('checks the conversation exists before streaming', async () => {
    conversations.getConversation.mockRejectedValue(new Error('404'));
    const res = new FakeResponse();
    await expect(
      controllerWith(jest.fn()).send(
        CONV,
        {
          content: 'q',
          attachmentIds: [],
          personality: 'neutral',
          applyCorrections: false,
        },
        res as unknown as Response,
      ),
    ).rejects.toThrow('404');
    expect(res.writeHead).not.toHaveBeenCalled();
  });
});
