import { describe, expect, test } from 'bun:test';
import { NO_FACTS, type BoardDependency, type PrLink, type Task } from '../../../contract/index.ts';
import { BoardIndex, blockedBy, danglingBy, type LaneSets } from '../../../daemon/lib/board/index.ts';
import { mergeGateOf } from '../../../daemon/lib/board/merge-gate.ts';
import {
  INTEGRATION_BRANCH,
  STACK_KIND,
  STACK_ROW_NOTE,
  isStackRow,
  mergeTargetBrief,
  ownedStackRows,
  retargetBase,
  stackChange,
  stackTargets,
} from '../../../daemon/lib/work/stack.ts';
import { MACHINE, OTHER_PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const NO_LANES: LaneSets = new Map();
const pr = (
  number: number,
  state: PrLink['state'] = 'open',
  refs: { readonly head?: string; readonly base?: string; readonly repo?: string } = {},
): PrLink => ({
  url: `https://github.com/${refs.repo ?? 'o/r'}/pull/${String(number)}`,
  number,
  repo: refs.repo ?? 'o/r',
  state,
  draft: false,
  checks: 'passing',
  mergedAt: state === 'merged' ? '2026-12-01T00:00:00.000Z' : null,
  mergeSha: state === 'merged' ? 'a'.repeat(40) : null,
  releasedIn: null,
  polledAt: '2026-12-01T00:00:00.000Z',
  ...(refs.head === undefined ? {} : { headRefName: refs.head }),
  ...(refs.base === undefined ? {} : { baseRefName: refs.base }),
});
const links = (branch: string | null, ...prs: PrLink[]): Task['links'] => ({ prs, branch, commits: [], docs: [] });
const row = (id: string, note = STACK_ROW_NOTE, extra: Partial<BoardDependency> = {}): BoardDependency =>
  ({ task: { id }, until: STACK_KIND, freedBy: 'merged', note, ...extra }) as BoardDependency;
const task = (id: string, over: Partial<Task> = {}): Task => workTask({}, { id, ...over });
const index = (...tasks: Task[]): BoardIndex => new BoardIndex(tasks, MACHINE);

describe('stackTargets', () => {
  test('a repo line whose branch is the work branch of another open task of the project stacks on it', () => {
    const lower = task('F1', { links: links('feature/a') });
    const upper = task('F2');
    const read = stackTargets(upper, [{ repo: 'o/r', base: 'feature/a' }], index(lower, upper));
    expect(read).toEqual({ ok: true, targets: [{ on: { id: 'F1' }, repo: 'o/r', branch: 'feature/a' }] });
  });

  test('a plain repo line, a branch nobody works on and the task itself are no stack', () => {
    const upper = task('F2', { links: links('mine') });
    const other = task('F1', { links: links('feature/a') });
    const repos = [
      { repo: 'o/r', base: null },
      { repo: 'o/r', base: 'nobody' },
      { repo: 'o/r', base: 'mine' },
    ];
    expect(stackTargets(upper, repos, index(other, upper))).toEqual({ ok: true, targets: [] });
  });

  test('a task of another project, a dropped one, a finished one, a failed one and one whose PR merged are no base', () => {
    const upper = task('F9');
    const lowers = [
      task('F1', { links: links('b'), projectId: OTHER_PROJECT as never }),
      task('F2', { links: links('b'), dropped: { reason: 'no', at: '2026-12-01T00:00:00.000Z' } as never }),
      workTask({ stage: 'done' }, { id: 'F3', links: links('b') }),
      workTask({ stage: 'failed' }, { id: 'F4', links: links('b') }),
      task('F5', { links: links('b', pr(5, 'merged')) }),
    ];
    expect(stackTargets(upper, [{ repo: 'o/r', base: 'b' }], index(upper, ...lowers))).toEqual({
      ok: true,
      targets: [],
    });
  });

  test('a branch two open tasks work on is refused with a sentence naming both, never picked', () => {
    const upper = task('F9');
    const read = stackTargets(
      upper,
      [{ repo: 'o/r', base: 'b' }],
      index(upper, task('F1', { links: links('b') }), task('F2', { links: links('b') })),
    );
    expect(read.ok).toBe(false);
    if (!read.ok)
      expect(read.problem).toBe(
        '&F9 says o/r merges into b, but &F1 and &F2 both work on that branch: name the base of one of them',
      );
  });

  test('a task whose own branch nobody linked is found by the head of its open PR in that repo', () => {
    const lower = task('F1', { links: links(null, pr(1, 'open', { head: 'feature/a' })) });
    const upper = task('F2');
    const read = stackTargets(upper, [{ repo: 'o/r', base: 'feature/a' }], index(lower, upper));
    expect(read).toEqual({ ok: true, targets: [{ on: { id: 'F1' }, repo: 'o/r', branch: 'feature/a' }] });
    const spelt = stackTargets(upper, [{ repo: 'O/R', base: 'feature/a' }], index(lower, upper));
    expect(spelt.ok && spelt.targets).toHaveLength(1);
  });

  test('the head of a merged or closed PR, of a PR in another repo, or one nobody read is no base', () => {
    const upper = task('F9');
    const lowers = [
      task('F1', { links: links(null, pr(1, 'merged', { head: 'b' })) }),
      task('F2', { links: links(null, pr(2, 'closed', { head: 'b' })) }),
      task('F3', { links: links(null, pr(3, 'open', { head: 'b', repo: 'o/other' })) }),
      task('F4', { links: links(null, pr(4, 'open')) }),
    ];
    expect(stackTargets(upper, [{ repo: 'o/r', base: 'b' }], index(upper, ...lowers))).toEqual({
      ok: true,
      targets: [],
    });
  });

  test('a task holding the branch by both its link and its PR head is one holder', () => {
    const lower = task('F1', { links: links('b', pr(1, 'open', { head: 'b' })) });
    const upper = task('F2');
    const read = stackTargets(upper, [{ repo: 'o/r', base: 'b' }], index(lower, upper));
    expect(read.ok && read.targets).toHaveLength(1);
  });

  test('a shared branch (the integration branch) is never a base, whatever task recorded it', () => {
    const umbrella = task('F1', { links: links('main', pr(1, 'open', { head: 'develop' })) });
    const upper = task('F2');
    const repos = [
      { repo: 'o/r', base: 'main' },
      { repo: 'o/r', base: 'develop' },
    ];
    expect(stackTargets(upper, repos, index(umbrella, upper))).toEqual({ ok: true, targets: [] });
  });

  test('a task above this one in the tree is never a base: a child into its parent’s epic branch is not stacked', () => {
    const epic = task('F1', { links: links('feature/epic') });
    const middle = task('F2', { parent: { id: 'F1' } as never });
    const child = task('F3', { parent: { id: 'F2' } as never });
    const repos = [{ repo: 'o/r', base: 'feature/epic' }];
    expect(stackTargets(child, repos, index(epic, middle, child))).toEqual({ ok: true, targets: [] });
    // A sibling, with no line of parents to the holder, is stacked as before.
    const sibling = task('F4');
    expect(stackTargets(sibling, repos, index(epic, middle, child, sibling))).toMatchObject({ ok: true });
    const read = stackTargets(sibling, repos, index(epic, sibling));
    expect(read.ok && read.targets).toHaveLength(1);
  });

  test('a loop in the tree ends the walk instead of hanging it', () => {
    const one = task('F1', { parent: { id: 'F2' } as never });
    const two = task('F2', { parent: { id: 'F1' } as never, links: links('b') });
    expect(stackTargets(one, [{ repo: 'o/r', base: 'b' }], index(one, two))).toEqual({ ok: true, targets: [] });
  });

  test('two repo lines on the same lower task make one target', () => {
    const lower = task('F1', { links: links('b') });
    const upper = task('F2');
    const read = stackTargets(
      upper,
      [
        { repo: 'o/a', base: 'b' },
        { repo: 'o/b', base: 'b' },
      ],
      index(lower, upper),
    );
    expect(read.ok && read.targets.map(target => target.repo)).toEqual(['o/a']);
  });
});

describe('the row marker', () => {
  test('is on a stack-after row the keeper wrote, and on nothing else', () => {
    expect(isStackRow(row('F1'))).toBe(true);
    expect(isStackRow(row('F1', 'by hand'))).toBe(false);
    expect(isStackRow(row('F1', undefined, { note: undefined }))).toBe(false);
    expect(isStackRow({ ...row('F1'), until: 'build-after' })).toBe(false);
  });
});

describe('retargetBase', () => {
  const lower = (...prs: PrLink[]) => ({ links: links('b', ...prs) });

  test('is the base the merged PR really had, whatever the spec says now', () => {
    expect(retargetBase(lower(pr(1, 'merged', { base: 'release/1' })), 'o/r', 'main')).toBe('release/1');
  });

  test('prefers a merged PR, then an open one, and the repo asked for', () => {
    const prs = [
      pr(1, 'open', { base: 'open-base' }),
      pr(2, 'merged', { base: 'merged-base' }),
      pr(3, 'merged', { base: 'other-repo-base', repo: 'o/other' }),
    ];
    expect(retargetBase(lower(...prs), 'o/r', null)).toBe('merged-base');
    expect(retargetBase(lower(...prs), 'o/other', null)).toBe('other-repo-base');
    expect(retargetBase(lower(...prs), null, null)).toBe('merged-base');
    expect(retargetBase(lower(pr(1, 'open', { base: 'open-base' })), 'o/r', 'spec')).toBe('open-base');
  });

  test('falls back to the base the lower task’s current spec names, then to the integration branch', () => {
    expect(retargetBase(lower(pr(1, 'merged')), 'o/r', 'spec-base')).toBe('spec-base');
    expect(retargetBase(lower(pr(1, 'merged')), 'o/r', null)).toBe(INTEGRATION_BRANCH);
    expect(retargetBase(lower(), null, null)).toBe(INTEGRATION_BRANCH);
  });
});

describe('ownedStackRows', () => {
  test('are the keeper rows nobody freed or overrode', () => {
    const upper = task('F9', {
      dependsOn: [
        row('F1'),
        row('F2', 'by hand'),
        row('F3', STACK_ROW_NOTE, { freedAt: '2026-12-01T00:00:00.000Z' }),
        row('F4', STACK_ROW_NOTE, { override: { by: 'owner', reason: 'go', at: '2026-12-01T00:00:00.000Z' } }),
        { task: { id: 'F5' }, until: 'shipped' } as BoardDependency,
      ],
    });
    expect(ownedStackRows(upper).map(each => each.task.id)).toEqual(['F1']);
  });
});

describe('stackChange', () => {
  const target = { on: { id: 'F1' }, repo: 'o/r', branch: 'b' };

  test('adds a target the task does not wait on yet', () => {
    const upper = task('F2');
    expect(stackChange(upper, [target], [{ repo: 'o/r', base: 'b' }], index(upper), [])).toEqual({
      add: [target],
      remove: [],
      shadowed: [],
    });
  });

  test('adds the row over the daemon’s claim-time wait on the target: merged is the stronger event', () => {
    const upper = task('F2', {
      dependsOn: [{ task: { id: 'F1' }, until: 'shipped' } as BoardDependency],
      facts: { ...NO_FACTS, claimWaits: [{ id: 'F1' as never }] },
    });
    expect(stackChange(upper, [target], [{ repo: 'o/r', base: 'b' }], index(upper), [])).toMatchObject({
      add: [target],
      shadowed: [],
    });
  });

  test('keeps a wait a person wrote on the target and reports the target as shadowed, whatever the kind', () => {
    for (const until of ['build-after', 'release-after', 'conflict']) {
      const upper = task('F2', { dependsOn: [{ task: { id: 'F1' }, until } as BoardDependency] });
      expect(stackChange(upper, [target], [{ repo: 'o/r', base: 'b' }], index(upper), [])).toMatchObject({
        add: [],
        shadowed: [{ target, kind: until }],
      });
    }
  });

  test('adds nothing, and says nothing, when the task already holds a stack wait on the target', () => {
    for (const note of [STACK_ROW_NOTE, 'by hand']) {
      const upper = task('F2', { dependsOn: [row('F1', note)] });
      expect(stackChange(upper, [target], [{ repo: 'o/r', base: 'b' }], index(upper), [])).toMatchObject({
        add: [],
        shadowed: [],
      });
    }
  });

  test('a wait that was freed is history: the row is added', () => {
    const upper = task('F2', {
      dependsOn: [{ task: { id: 'F1' }, until: 'build-after', freedAt: '2026-12-01T00:00:00.000Z' } as BoardDependency],
    });
    expect(stackChange(upper, [target], [{ repo: 'o/r', base: 'b' }], index(upper), []).add).toEqual([target]);
  });

  test('adds nothing for a wait the lead waived on purpose (undepend)', () => {
    const upper = task('F2');
    expect(stackChange(upper, [target], [{ repo: 'o/r', base: 'b' }], index(upper), [{ id: 'F1' }]).add).toEqual([]);
  });

  test('takes a row out only when its spec no longer names the branch of the task it waits on', () => {
    const lower = task('F1', { links: links('b') });
    const upper = task('F2', { dependsOn: [row('F1')] });
    expect(stackChange(upper, [], [{ repo: 'o/r', base: 'b' }], index(lower, upper), []).remove).toEqual([]);
    expect(stackChange(upper, [], [{ repo: 'o/r', base: 'other' }], index(lower, upper), []).remove).toEqual([
      { id: 'F1' },
    ]);
    expect(stackChange(upper, [], [], index(lower, upper), []).remove).toEqual([{ id: 'F1' }]);
  });

  test('keeps a row whose lower task the board cannot read or that records no branch, and one a person wrote', () => {
    const upper = task('F2', { dependsOn: [row('F1'), row('F3'), row('F4', 'by hand')] });
    const bare = task('F3');
    expect(stackChange(upper, [], [], index(upper, bare, task('F4', { links: links('x') })), []).remove).toEqual([]);
  });
});

describe('the stack is a stored wait, so the board reads it like any other', () => {
  const lower = (over: Partial<Task> = {}): Task => task('F1', { links: links('b', pr(1)), ...over });
  const upper = (): Task => task('F2', { links: links(null, pr(2)), dependsOn: [row('F1')] });

  test('blockedBy shows it while the task below has not merged, and not after', () => {
    expect(blockedBy(upper(), index(lower(), upper()), NO_LANES)).toEqual([{ id: 'F1' }]);
    const merged = lower({ links: links('b', pr(1, 'merged')) });
    expect(blockedBy(upper(), index(merged, upper()), NO_LANES)).toEqual([]);
  });

  test('the merge gate holds the upper PR until the lower one merged: a three-task stack merges only bottom up', () => {
    const bottom = task('F1', { links: links('b1', pr(1)) });
    const middle = task('F2', { links: links('b2', pr(2)), dependsOn: [row('F1')] });
    const top = task('F3', { links: links('b3', pr(3)), dependsOn: [row('F2')] });
    const waits = (url: string, ...board: Task[]) =>
      mergeGateOf(url, { index: new BoardIndex(board, MACHINE), laneSets: NO_LANES, unreadable: [] })?.waits.map(
        wait => [wait.card.id, wait.on.id, wait.until],
      );
    const url = (n: number): string => `https://github.com/o/r/pull/${String(n)}`;
    expect(waits(url(1), bottom, middle, top)).toEqual([]);
    expect(waits(url(2), bottom, middle, top)).toEqual([['F2', 'F1', STACK_KIND]]);
    expect(waits(url(3), bottom, middle, top)).toEqual([['F3', 'F2', STACK_KIND]]);
    const bottomMerged = { ...bottom, links: links('b1', pr(1, 'merged')) };
    expect(waits(url(2), bottomMerged, middle, top)).toEqual([]);
    expect(waits(url(3), bottomMerged, middle, top)).toEqual([['F3', 'F2', STACK_KIND]]);
    const middleMerged = { ...middle, links: links('b2', pr(2, 'merged')) };
    expect(waits(url(3), bottomMerged, middleMerged, top)).toEqual([]);
  });

  test('a dropped task below makes the wait dangling, never silently open', () => {
    const dropped = lower({ dropped: { reason: 'gone', at: '2026-12-01T00:00:00.000Z' } as never });
    expect(danglingBy(upper(), index(dropped, upper()), NO_LANES)).toEqual([{ id: 'F1' }]);
    expect(blockedBy(upper(), index(dropped, upper()), NO_LANES)).toEqual([{ id: 'F1' }]);
    expect(danglingBy(upper(), index(upper()), NO_LANES)).toEqual([{ id: 'F1' }]);
  });
});

describe('mergeTargetBrief', () => {
  test('says nothing when the spec names no repo and the task waits on no stack', () => {
    expect(mergeTargetBrief([], [])).toEqual([]);
  });

  test('tells the lead the base of every repo, and for a stacked task what merges first and where to retarget', () => {
    const lines = mergeTargetBrief(
      [
        { repo: 'o/r', base: 'feature/a' },
        { repo: 'o/s', base: null },
      ],
      [{ task: { id: 'F1' as never }, retarget: 'main' }],
    );
    expect(lines.join('\n')).toBe(
      [
        '',
        'Where it merges (from the spec):',
        '- o/r: open your PR against feature/a, not the integration branch',
        '- o/s: the integration branch',
        '- &F1 merges first; when it has, retarget your PR onto main.',
      ].join('\n'),
    );
  });
});
