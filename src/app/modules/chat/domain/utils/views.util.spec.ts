import { Message } from 'src/app/common-proto/messages/domain_conversation/message/message_entities';
import { toMessageView } from './views.util';

const message = (over: Partial<Message> = {}): Message => ({
  id: 'm1',
  conversationId: 'c1',
  role: 'assistant',
  content: 'Paris [1].',
  citationsJson: '[]',
  promptTokens: 10,
  completionTokens: 2,
  createdAt: '2026-11-29T00:00:00.000Z',
  attachmentsJson: '',
  personality: 'ultron',
  ...over,
});

describe('toMessageView', () => {
  it('returns the personality that wrote the answer', () => {
    expect(toMessageView(message()).personality).toBe('ultron');
  });

  it("falls back to 'neutral' when the service layer sends none", () => {
    expect(toMessageView(message({ personality: '' })).personality).toBe(
      'neutral',
    );
  });

  it('parses empty JSON fields as empty arrays', () => {
    const view = toMessageView(message());
    expect(view.attachments).toEqual([]);
    expect(view.citations).toEqual([]);
  });
});
