import { describe, expect, it } from 'bun:test';
import { scrollVerdict } from '../../../src/scroll/transcript-follow.ts';

/** What one scroll says of somebody who stands at the end of a list that grows (`transcript-follow.ts`). */
describe('leaving the end of a list that grows', () => {
  const end = { lastScrollTop: 14_448, scrollHeight: 15_073, clientHeight: 625 };
  const reader = { following: true, byReader: true };

  it('is a move up that is longer than what the content lost in the same frame', () => {
    const turned = { scrollTop: 14_048, scrollHeight: 15_055, clientHeight: 625 };
    expect(scrollVerdict(turned, end, reader)).toBe('detach');
  });

  it('is not what the browser does alone when the content or the box changed its height', () => {
    expect(scrollVerdict({ scrollTop: 14_430, scrollHeight: 15_055, clientHeight: 625 }, end, reader)).toBe('stay');
    expect(scrollVerdict({ scrollTop: 14_400, scrollHeight: 15_073, clientHeight: 673 }, end, reader)).toBe('stay');
  });
});
