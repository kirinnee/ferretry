import { describe, expect, test } from 'bun:test';
import { BoardPort, mergeHoldWords, repoWaitWords, taskWaitWords } from '../../../contract/index.ts';
import { boot } from '../../integration/daemon/harness.ts';

/** What other plugins read before a merge: Board's merge gate through the port, and the one sentence the repo order says. */
describe('BoardApi.mergeGate', () => {
  test('answers for a pull request no task links: nothing to wait on', async () => {
    const board = (await boot()).host.provided(BoardPort);
    const answer = await board.mergeGate?.('https://github.com/octo/argon/pull/12');
    expect(answer).toEqual({
      pr: 'https://github.com/octo/argon/pull/12',
      unit: [],
      linking: [],
      waits: [],
      repoWaits: [],
      unreadable: [],
    });
  });

  test('rejects an address that is not a GitHub pull request, so a caller that gates a merge treats it as "not now"', async () => {
    const board = (await boot()).host.provided(BoardPort);
    await expect(board.mergeGate?.('https://example.com/not/a/pr')).rejects.toThrow('not a GitHub pull request URL');
  });
});

describe('repoWaitWords', () => {
  const wait = (first: string) => ({ first });

  test('names the one earlier pull request, as owner/name#number', () => {
    expect(repoWaitWords([wait('https://github.com/octo/argon/pull/12')])).toBe(
      "Not yet: this pull request ships after octo/argon#12 (the project's repo order). Merge that one first.",
    );
  });

  test('names each earlier pull request once, in the order given', () => {
    expect(
      repoWaitWords([
        wait('https://github.com/octo/argon/pull/12'),
        wait('https://github.com/octo/zinc/pull/3'),
        wait('https://github.com/octo/argon/pull/12'),
      ]),
    ).toBe(
      "Not yet: this pull request ships after octo/argon#12, octo/zinc#3 (the project's repo order). Merge those first.",
    );
  });

  test('keeps a link that is not a GitHub pull request address as written, and says nothing when nothing waits', () => {
    expect(repoWaitWords([wait('somewhere else')])).toContain('after somewhere else (');
    expect(repoWaitWords([])).toBeUndefined();
  });
});

describe('taskWaitWords and mergeHoldWords', () => {
  const stack = { card: { id: 'F2' }, on: { id: 'F1' }, until: 'stack-after' } as never;
  const clash = { card: { id: 'F3' }, on: { id: 'F4' }, until: 'shipped' } as never;
  const repo = {
    card: { id: 'F2' },
    pr: 'https://github.com/octo/demo/pull/7',
    first: 'https://github.com/octo/argon/pull/12',
  };

  test('names the held task, the task it waits on and the kind of wait', () => {
    expect(taskWaitWords([stack])).toBe(
      'Not yet: the board holds this pull request: F2 waits on F1 (stack-after). It merges once that wait is freed.',
    );
  });

  test('names every wait once and says nothing when nothing waits', () => {
    expect(taskWaitWords([stack, clash, stack])).toBe(
      'Not yet: the board holds this pull request: F2 waits on F1 (stack-after), F3 waits on F4 (shipped). It merges once those waits are freed.',
    );
    expect(taskWaitWords([])).toBeUndefined();
  });

  test('says the task waits and the repo waits together, and nothing when neither holds', () => {
    const both = mergeHoldWords({ waits: [stack], repoWaits: [repo] });
    expect(both).toContain('F2 waits on F1 (stack-after)');
    expect(both).toContain('octo/argon#12');
    expect(mergeHoldWords({ waits: [stack], repoWaits: [] })).toBe(taskWaitWords([stack]));
    expect(mergeHoldWords({ waits: [], repoWaits: [repo] })).toBe(repoWaitWords([repo]));
    expect(mergeHoldWords({ waits: [], repoWaits: [] })).toBeUndefined();
  });
});
