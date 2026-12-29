/** How a Request that left the list ended, read from the whole ask: an item says the same of it. */
import { describe, expect, it } from 'bun:test';
import { endedRequest } from '../../../app/lib/request-over.ts';
import { full } from '../../support/app/ask-world.ts';

const AT = '2026-12-28T23:14:00.000Z';
const said = (over: Parameters<typeof full>[1]) => endedRequest(full(1, over))?.ended?.said;

describe('a Request that left the list', () => {
  it('has no end while the machine still holds it open', () => {
    expect(endedRequest(full(1))).toBeUndefined();
  });

  it('says a yes, a no, another answer, nobody in time, or that it ended by itself', () => {
    const answered = { state: 'answered', closedAt: AT } as const;
    expect(said({ ...answered, closeReason: 'approved' })).toBe('yes');
    expect(said({ ...answered, answer: { effect: 'reject' } })).toBe('no');
    expect(
      said({
        ...answered,
        raiser: 'git-accounts',
        raiseKey: 'gh-ask:ab:1',
        answer: { effect: 'choose', choice: 'Allow once' },
      }),
    ).toBe('yes');
    expect(said({ ...answered, answer: { effect: 'choose', choice: 'Blue' } })).toBe('answered');
    expect(said({ state: 'dismissed', closedAt: AT, closeReason: 'expired' })).toBe('late');
    expect(said({ state: 'dismissed', closedAt: AT, answer: 'words of an old build' })).toBe('other');
  });

  it('carries who and when, and nothing of what was asked', () => {
    expect(
      endedRequest(full(1, { state: 'answered', closedAt: AT, answeredBy: 'host', closeReason: 'approved' })),
    ).toEqual({
      id: 'A1',
      state: 'ended',
      ended: { said: 'yes', at: AT, by: 'host' },
    } as never);
  });
});
