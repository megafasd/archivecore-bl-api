import type { Condensed } from './focus.util';
import { asksWhichKind, resolveRoute } from './route.util';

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
