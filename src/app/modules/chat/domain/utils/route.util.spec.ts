import type { Condensed } from './focus.util';
import {
  asksAboutChat,
  asksAcrossFiles,
  asksWhichKind,
  resolveRoute,
} from './route.util';

const condensed = (over: Partial<Condensed> = {}): Condensed => ({
  route: 'content',
  query: 'q',
  fileId: null,
  correction: null,
  fact: null,
  refersTo: 'new_question',
  ...over,
});
const none = { pointedAt: [] };

describe('resolveRoute', () => {
  it("follows the router's choice", () => {
    expect(resolveRoute(condensed({ route: 'inventory' }), none)).toBe(
      'inventory',
    );
    expect(resolveRoute(condensed({ route: 'general' }), none)).toBe('general');
    expect(resolveRoute(condensed(), none)).toBe('content');
  });

  it('searches content when files are sent with the message', () => {
    expect(
      resolveRoute(condensed({ route: 'general' }), {
        pointedAt: ['d1'],
      }),
    ).toBe('content');
  });

  it('searches content when the router matched a file', () => {
    expect(
      resolveRoute(condensed({ route: 'inventory', fileId: 'd1' }), none),
    ).toBe('content');
  });

  it('searches content for a correction or a stated fact', () => {
    expect(
      resolveRoute(
        condensed({
          route: 'general',
          correction: { wrong: 'a', right: 'b' },
        }),
        none,
      ),
    ).toBe('content');
    expect(
      resolveRoute(
        condensed({ route: 'general', fact: 'Artist: Ivo Brandt' }),
        none,
      ),
    ).toBe('content');
  });
});

describe('asksWhichKind', () => {
  it.each([
    'Which file was the video?',
    'which one is a recording?',
    'Which of these are photos?',
    'which of my files is the PDF',
  ])('is true for "%s"', (t) => expect(asksWhichKind(t)).toBe(true));

  it.each([
    'Which file mentions a captain?',
    'Which video talks about the budget?',
    'What is in the video?',
    'which is better, tea or coffee?',
    'Which planet is the largest?',
  ])('is false for "%s"', (t) => expect(asksWhichKind(t)).toBe(false));
});

describe('asksAboutChat', () => {
  it.each([
    'What was the first thing I asked you in this chat?',
    'What did you say about the rent?',
    'what did I ask earlier',
    'Can you recap our conversation?',
    'Summarize this chat',
    'What was the last question I asked?',
  ])('is true for "%s"', (t) => expect(asksAboutChat(t)).toBe(true));

  it.each([
    'What did the captain say?',
    'What is the first thing to check in a lease?',
    'Who leads Project Pelican?',
    'Can you explain that more simply?',
    'What have you got on the budget?',
  ])('is false for "%s"', (t) => expect(asksAboutChat(t)).toBe(false));
});

describe('asksAcrossFiles', () => {
  it.each([
    'Which of them mentions a captain, and who is it?',
    'Do any of these say when it opens?',
    'Does each of the files have a date?',
    'which of the recordings is longest',
  ])('is true for "%s"', (t) => expect(asksAcrossFiles(t)).toBe(true));

  it.each([
    'Which file mentions a captain?',
    'Who is the captain?',
    'Which planet is the largest of them all?',
    'Give me one of your tips',
  ])('is false for "%s"', (t) => expect(asksAcrossFiles(t)).toBe(false));
});
