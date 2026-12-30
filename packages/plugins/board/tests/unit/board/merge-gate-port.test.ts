import { describe, expect, test } from 'bun:test';
import {
  BoardPort,
  MAX_MERGE_HOLD_LISTED,
  mergeHoldWords,
  mergeOrderNote,
  repoWaitWords,
  taskWaitWords,
} from '../../../contract/index.ts';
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
      'Not yet: the board holds this pull request: &F2 waits on &F1 (stack-after). It merges once that wait is freed.',
    );
  });

  test('names every wait once and says nothing when nothing waits', () => {
    expect(taskWaitWords([stack, clash, stack])).toBe(
      'Not yet: the board holds this pull request: &F2 waits on &F1 (stack-after); &F3 waits on &F4 (shipped). It merges once those waits are freed.',
    );
    expect(taskWaitWords([])).toBeUndefined();
  });

  test('says the task waits and the repo waits together, and nothing when neither holds', () => {
    const both = mergeHoldWords({ waits: [stack], repoWaits: [repo] });
    expect(both).toContain('&F2 waits on &F1 (stack-after)');
    expect(both).toContain('octo/argon#12');
    expect(mergeHoldWords({ waits: [stack], repoWaits: [] })).toBe(taskWaitWords([stack]));
    expect(mergeHoldWords({ waits: [], repoWaits: [repo] })).toBe(repoWaitWords([repo]));
    expect(mergeHoldWords({ waits: [], repoWaits: [] })).toBeUndefined();
  });

  test('beside a merge the same waits are a plain fact, for they held nothing back', () => {
    expect(mergeOrderNote({ waits: [stack], repoWaits: [repo] })).toBe(
      "on the board &F2 waits on &F1 (stack-after); the project's repo order has octo/argon#12 before this pull request.",
    );
    expect(mergeOrderNote({ waits: [clash], repoWaits: [] })).toBe('on the board &F3 waits on &F4 (shipped).');
    expect(mergeOrderNote({ waits: [], repoWaits: [] })).toBeUndefined();
    const prs = Array.from({ length: 12 }, (_, index) => ({
      first: `https://github.com/octo/argon/pull/${String(index + 1)}`,
    }));
    expect(mergeOrderNote({ waits: [stack], repoWaits: prs as never })).toContain('octo/argon#9 before');
    expect(mergeOrderNote({ waits: [stack], repoWaits: prs as never })).toContain('and 3 more.');
  });

  test('lists at most ten waits and says how many more, so no sentence outgrows a route’s limit', () => {
    const waits = Array.from({ length: 12 }, (_, index) => ({
      card: { id: 'F2' },
      on: { id: `F${String(10 + index)}` },
      until: 'build-after',
    })) as never;
    const said = taskWaitWords(waits) ?? '';
    expect(said).toContain('&F2 waits on &F10 (build-after), &F11 (build-after)');
    expect(said).toContain('&F19 (build-after) and 2 more.');
    expect(said.match(/&F2 waits on/gu)).toHaveLength(1);
    expect(said).not.toContain('&F20');
    const prs = Array.from({ length: 11 }, (_, index) => ({
      first: `https://github.com/octo/argon/pull/${String(index + 1)}`,
    }));
    expect(repoWaitWords(prs)).toContain('octo/argon#10 and 1 more (the project');
    // Both lists full: the ten waits are all tasks, the repo waits are counted in `and K more`, and the sentence stays inside its limit.
    const long = Array.from({ length: 10 }, (_, index) => ({
      first: `https://github.com/some-organisation/a-very-long-repository-name-${'x'.repeat(60)}/pull/${String(index + 1)}`,
    }));
    const full = mergeHoldWords({ waits, repoWaits: long as never });
    expect(full?.length).toBeLessThanOrEqual(1000);
    expect(full).toContain('and 12 more.');
    expect(full?.endsWith('lists every wait.')).toBe(true);
    expect(MAX_MERGE_HOLD_LISTED).toBe(10);
  });

  test('one cap across both kinds: ten build-after waits and one repo wait name ten and say "and 1 more"', () => {
    const waits = Array.from({ length: 10 }, (_, index) => ({
      card: { id: 'F2' },
      on: { id: `F${String(10 + index)}` },
      until: 'build-after',
    })) as never;
    const said =
      mergeHoldWords({ waits, repoWaits: [{ first: 'https://github.com/octo/argon/pull/12' }] as never }) ?? '';
    expect(said).toContain('&F19 (build-after) and 1 more.');
    expect(said).not.toContain('octo/argon#12');
    expect(said).toContain('fy task merge-gate');
    // Task waits fill the cap first; repo waits take what is left, and the count covers both kinds.
    const mixed = mergeHoldWords({
      waits: (waits as unknown as unknown[]).slice(0, 8) as never,
      repoWaits: Array.from({ length: 4 }, (_, index) => ({
        first: `https://github.com/octo/argon/pull/${String(index + 1)}`,
      })) as never,
    });
    expect(mixed).toContain('&F17 (build-after).');
    expect(mixed).toContain('octo/argon#1, octo/argon#2 and 2 more (the project');
    expect(mixed).toContain('fy task merge-gate');
  });

  test('eleven long repo names: the count survives the clip, the names are shortened, the pointer is whole', () => {
    const long = Array.from({ length: 11 }, (_, index) => ({
      first: `https://github.com/some-organisation/${String(index).padStart(2, '0')}-${'x'.repeat(95)}/pull/1`,
    }));
    const said = mergeHoldWords({ waits: [], repoWaits: long as never }) ?? '';
    expect(said.length).toBeLessThanOrEqual(1000);
    expect(said).toContain('…');
    expect(said).toContain(' and 1 more (the project');
    expect(said.endsWith('lists every wait.')).toBe(true);
    // Task waits with absurd ids that no name can be shortened enough for: the count is still said.
    const absurd = Array.from({ length: 10 }, (_, index) => ({
      card: { id: `F${String(index)}${'9'.repeat(150)}` },
      on: { id: 'F1' },
      until: 'stack-after',
    })) as never;
    const cut =
      mergeHoldWords({ waits: absurd, repoWaits: [{ first: 'https://github.com/octo/argon/pull/12' }] as never }) ?? '';
    expect(cut.length).toBeLessThanOrEqual(1000);
    expect(cut).toContain(' and 1 more…');
    expect(cut.endsWith('lists every wait.')).toBe(true);
  });
});
