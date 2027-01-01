import { describe, expect, test } from 'bun:test';
import { isOfPage } from '../../../src/session/of-page.ts';

describe('a request is about what the page on screen shows', () => {
  test('when it names the same thing as the address of the page', () => {
    expect(isOfPage('/v1/ferrets/f1/conversation-rows', '/d/home/ferrets/f1/chat')).toBe(true);
    expect(isOfPage('/v1/ferrets/f1', '/app/d/home/ferrets/f1/chat')).toBe(true);
  });
  test('and not when it names another thing, a list, or the same id of another kind', () => {
    expect(isOfPage('/v1/ferrets/f2/prompt', '/d/home/ferrets/f1/chat')).toBe(false);
    expect(isOfPage('/v1/ferrets', '/d/home/ferrets/f1/chat')).toBe(false);
    expect(isOfPage('/v1/board/f1', '/d/home/ferrets/f1/chat')).toBe(false);
    expect(isOfPage('/v1/ferrets/f1/prompt', '/d/home/ferrets')).toBe(false);
    expect(isOfPage('/v1/ferrets/f1/prompt', '/')).toBe(false);
  });
});
