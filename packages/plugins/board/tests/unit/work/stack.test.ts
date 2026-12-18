import { describe, expect, test } from 'bun:test';
import type { BoardDependency, PrLink, Task } from '../../../contract/index.ts';
import { BoardIndex, blockedBy, danglingBy, type LaneSets } from '../../../daemon/lib/board/index.ts';
import { mergeGateOf } from '../../../daemon/lib/board/merge-gate.ts';
import {
  STACK_KIND,
  mergeTargetBrief,
  ownedStackRows,
  retargetBaseOf,
  stackChange,
  stackNote,
  stackTargets,
} from '../../../daemon/lib/work/stack.ts';
import { MACHINE, OTHER_PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const NO_LANES: LaneSets = new Map();
const pr = (number: number, state: PrLink['state'] = 'open'): PrLink => ({
  url: `https://github.com/o/r/pull/${String(number)}`,
  number,
  repo: 'o/r',
  state,
  draft: false,
  checks: 'passing',
  mergedAt: state === 'merged' ? '2026-12-01T00:00:00.000Z' : null,
  mergeSha: state === 'merged' ? 'a'.repeat(40) : null,
  releasedIn: null,
  polledAt: '2026-12-01T00:00:00.000Z',
});
const links = (branch: string | null, ...prs: PrLink[]): Task['links'] => ({ prs, branch, commits: [], docs: [] });
const row = (id: string, note = stackNote('main'), extra: Partial<BoardDependency> = {}): BoardDependency =>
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

describe('stackNote and retargetBaseOf', () => {
  test('the note says where the PR goes once the task below merged, and reads back', () => {
    expect(retargetBaseOf(row('F1', stackNote('release/1')))).toBe('release/1');
    expect(retargetBaseOf(row('F1', stackNote(null)))).toBe('the integration branch');
  });

  test('a block a person wrote, another kind, and a note without a base read as no stack row of the keeper', () => {
    expect(retargetBaseOf(row('F1', 'by hand'))).toBeNull();
    expect(retargetBaseOf(row('F1', undefined, { note: undefined }))).toBeNull();
    expect(retargetBaseOf({ ...row('F1'), until: 'build-after' })).toBeNull();
    expect(retargetBaseOf(row('F1', 'stack: nothing here'))).toBeNull();
  });
});

describe('ownedStackRows', () => {
  test('are the keeper rows nobody freed or overrode', () => {
    const upper = task('F9', {
      dependsOn: [
        row('F1'),
        row('F2', 'by hand'),
        row('F3', stackNote('x'), { freedAt: '2026-12-01T00:00:00.000Z' }),
        row('F4', stackNote('x'), { override: { by: 'owner', reason: 'go', at: '2026-12-01T00:00:00.000Z' } }),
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
    });
  });

  test('adds nothing when the task already waits on the target, whatever the kind', () => {
    const upper = task('F2', { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' } as BoardDependency] });
    expect(stackChange(upper, [target], [{ repo: 'o/r', base: 'b' }], index(upper), []).add).toEqual([]);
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
      [row('F1', stackNote('main'))],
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

  test('a stack row that is freed or overridden is no longer told', () => {
    const freed = row('F1', stackNote('main'), { freedAt: '2026-12-01T00:00:00.000Z' });
    const over = row('F2', stackNote('main'), {
      override: { by: 'owner', reason: 'go', at: '2026-12-01T00:00:00.000Z' },
    });
    expect(mergeTargetBrief([], [freed, over])).toEqual([]);
  });
});
