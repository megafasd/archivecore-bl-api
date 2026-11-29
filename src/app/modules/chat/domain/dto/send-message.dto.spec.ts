import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SendMessageDto } from './send-message.dto';

const check = async (body: object) => {
  const dto = plainToInstance(SendMessageDto, body);
  const errors = await validate(dto, { whitelist: true });
  return {
    dto,
    messages: errors.flatMap((e) => Object.values(e.constraints ?? {})),
  };
};

describe('SendMessageDto', () => {
  it('trims content and defaults attachmentIds', async () => {
    const { dto, messages } = await check({ content: '  hi  ' });
    expect(messages).toEqual([]);
    expect(dto.content).toBe('hi');
    expect(dto.attachmentIds).toEqual([]);
    expect(dto.personality).toBe('neutral');
    expect(dto.applyCorrections).toBe(false);
  });

  it('accepts applyCorrections as a boolean only', async () => {
    const ok = await check({ content: 'q', applyCorrections: true });
    expect(ok.messages).toEqual([]);
    expect(ok.dto.applyCorrections).toBe(true);
    expect(
      (await check({ content: 'q', applyCorrections: 'yes' })).messages,
    ).toContain('applyCorrections must be a boolean');
  });

  it('requires non-blank content', async () => {
    expect((await check({ content: '   ' })).messages).toContain(
      'content is required',
    );
    expect((await check({})).messages).toContain('content is required');
  });

  it('accepts only UUIDs as attachments', async () => {
    expect(
      (
        await check({
          content: 'q',
          attachmentIds: ['0192f3a0-0000-7000-8000-0000000000c1'],
        })
      ).messages,
    ).toEqual([]);
    expect(
      (await check({ content: 'q', attachmentIds: ['nope'] })).messages,
    ).toContain('attachmentIds must be an array of UUIDs');
  });

  it('accepts only known personalities', async () => {
    const ok = await check({ content: 'q', personality: 'ultron' });
    expect(ok.messages).toEqual([]);
    expect(ok.dto.personality).toBe('ultron');
    expect(
      (await check({ content: 'q', personality: 'loki' })).messages,
    ).toContain(
      'personality must be one of neutral, vision, edith, friday, ultron',
    );
  });
});
