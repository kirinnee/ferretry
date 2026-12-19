import { describe, expect, test } from 'bun:test';
import {
  NO_FACTS,
  type BoardDependency,
  type PrLink,
  type Task,
  type TaskRef,
  workSpecOf,
} from '../../../contract/index.ts';
import { BoardIndex, blockedBy, danglingBy, type LaneSets } from '../../../daemon/lib/board/index.ts';
import { mergeGateOf, mergeGateReading } from '../../../daemon/lib/board/merge-gate.ts';
import {
  INTEGRATION_BRANCH,
  STACK_KIND,
  STACK_ROW_NOTE,
  isStackRow,
  mergeTargetBrief,
  ownedStackRows,
  retargetBase,
  stackChange,
  stackedOn,
} from '../../../daemon/lib/work/stack.ts';
import { MACHINE, MemoryBoardStore, OTHER_PROJECT } from '../../support/board.ts';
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
/** The task with a spec whose `Repos` section says these lines (`<repo> into <branch>`, or a plain repo). */
const says = (upper: Task, repos: string): Task => ({
  ...upper,
  work: {
    kind: 'make',
    stage: 'work',
    ...upper.work,
    spec: workSpecOf({ version: 1, markdown: `# Make spec\n\n## Repos\n\n${repos}\n` }),
  },
});
/** What the sweep and the gate read for an upper task whose spec says these repo lines: the targets only. */
const targetsOf = (upper: Task, repos: readonly { repo: string; base: string | null }[], board: BoardIndex) => {
  const said = says(
    upper,
    repos.map(({ repo, base }) => (base === null ? repo : `${repo} into ${base}`)).join('\n') || 'o/r',
  );
  const read = stackedOn(said, board);
  return read.ok ? { ok: true as const, targets: read.targets } : read;
};

describe('stackedOn (its targets)', () => {
  test('a repo line whose branch is the work branch of another open task of the project stacks on it', () => {
    const lower = task('F1', { links: links('feature/a') });
    const upper = task('F2');
    const read = targetsOf(upper, [{ repo: 'o/r', base: 'feature/a' }], index(lower, upper));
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
    expect(targetsOf(upper, repos, index(other, upper))).toEqual({ ok: true, targets: [] });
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
    expect(targetsOf(upper, [{ repo: 'o/r', base: 'b' }], index(upper, ...lowers))).toEqual({
      ok: true,
      targets: [],
    });
  });

  test('a branch two open tasks work on is refused with a sentence naming both, never picked', () => {
    const upper = task('F9');
    const read = targetsOf(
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
    const read = targetsOf(upper, [{ repo: 'o/r', base: 'feature/a' }], index(lower, upper));
    expect(read).toEqual({ ok: true, targets: [{ on: { id: 'F1' }, repo: 'o/r', branch: 'feature/a' }] });
    const spelt = targetsOf(upper, [{ repo: 'O/R', base: 'feature/a' }], index(lower, upper));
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
    expect(targetsOf(upper, [{ repo: 'o/r', base: 'b' }], index(upper, ...lowers))).toEqual({
      ok: true,
      targets: [],
    });
  });

  test('a task holding the branch by both its link and its PR head is one holder', () => {
    const lower = task('F1', { links: links('b', pr(1, 'open', { head: 'b' })) });
    const upper = task('F2');
    const read = targetsOf(upper, [{ repo: 'o/r', base: 'b' }], index(lower, upper));
    expect(read.ok && read.targets).toHaveLength(1);
  });

  test('a shared branch (the integration branch) is never a base, whatever task recorded it', () => {
    const umbrella = task('F1', { links: links('main', pr(1, 'open', { head: 'develop' })) });
    const upper = task('F2');
    const repos = [
      { repo: 'o/r', base: 'main' },
      { repo: 'o/r', base: 'develop' },
    ];
    expect(targetsOf(upper, repos, index(umbrella, upper))).toEqual({ ok: true, targets: [] });
  });

  test('a task above this one in the tree is never a base: a child into its parent’s epic branch is not stacked', () => {
    const epic = task('F1', { links: links('feature/epic') });
    const middle = task('F2', { parent: { id: 'F1' } as never });
    const child = task('F3', { parent: { id: 'F2' } as never });
    const repos = [{ repo: 'o/r', base: 'feature/epic' }];
    expect(targetsOf(child, repos, index(epic, middle, child))).toEqual({ ok: true, targets: [] });
    // A sibling, with no line of parents to the holder, is stacked as before.
    const sibling = task('F4');
    expect(targetsOf(sibling, repos, index(epic, middle, child, sibling))).toMatchObject({ ok: true });
    const read = targetsOf(sibling, repos, index(epic, sibling));
    expect(read.ok && read.targets).toHaveLength(1);
  });

  test('a loop in the tree ends the walk instead of hanging it', () => {
    const one = task('F1', { parent: { id: 'F2' } as never });
    const two = task('F2', { parent: { id: 'F1' } as never, links: links('b') });
    expect(targetsOf(one, [{ repo: 'o/r', base: 'b' }], index(one, two))).toEqual({ ok: true, targets: [] });
  });

  test('two repo lines on the same lower task make one target', () => {
    const lower = task('F1', { links: links('b') });
    const upper = task('F2');
    const read = targetsOf(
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
  const lowerOn = (branch = 'b') => task('F1', { links: links(branch) });
  /** What the sweep reads for a task whose spec says `repos`: the one answer, then what to write. */
  const changeOf = (upper: Task, repos: string, board: readonly Task[], waived: readonly TaskRef[] = []) => {
    const said = says(upper, repos);
    const found = stackedOn(said, index(said, ...board));
    if (!found.ok) throw new Error(found.problem);
    return stackChange(said, found, index(said, ...board), waived);
  };
  const target = { on: { id: 'F1' }, repo: 'o/r', branch: 'b' };

  test('adds a target the task does not wait on yet', () => {
    expect(changeOf(task('F2'), 'o/r into b', [lowerOn()])).toEqual({
      add: [target],
      remove: [],
      spent: [],
      shadowed: [],
    });
  });

  test('adds the row over the daemon’s claim-time wait on the target: merged is the stronger event', () => {
    const upper = task('F2', {
      dependsOn: [{ task: { id: 'F1' }, until: 'shipped' } as BoardDependency],
      facts: { ...NO_FACTS, claimWaits: [{ id: 'F1' as never }] },
    });
    expect(changeOf(upper, 'o/r into b', [lowerOn()])).toMatchObject({ add: [target], shadowed: [], spent: [] });
  });

  test('keeps a wait a person wrote on the target and reports the target as shadowed, whatever the kind', () => {
    for (const until of ['build-after', 'release-after', 'conflict']) {
      const upper = task('F2', { dependsOn: [{ task: { id: 'F1' }, until } as BoardDependency] });
      expect(changeOf(upper, 'o/r into b', [lowerOn()])).toMatchObject({
        add: [],
        spent: [],
        shadowed: [{ target, kind: until }],
      });
    }
  });

  test('a person’s wait whose event already happened is spent: freed first, and the row takes its place', () => {
    const built = workTask({ milestones: { builtAt: '2026-12-01T00:00:00.000Z' } }, { id: 'F1', links: links('b') });
    const upper = task('F2', { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' } as BoardDependency] });
    expect(changeOf(upper, 'o/r into b', [built])).toMatchObject({
      add: [target],
      spent: [{ on: { id: 'F1' }, kind: 'build-after' }],
      shadowed: [],
    });
    // The same wait before its event stays, as before.
    expect(changeOf(upper, 'o/r into b', [lowerOn()])).toMatchObject({ add: [], spent: [], shadowed: [{ target }] });
  });

  test('adds nothing, and says nothing, when the task already holds a stack wait on the target', () => {
    for (const note of [STACK_ROW_NOTE, 'by hand']) {
      const upper = task('F2', { dependsOn: [row('F1', note)] });
      expect(changeOf(upper, 'o/r into b', [lowerOn()])).toMatchObject({ add: [], spent: [], shadowed: [] });
    }
  });

  test('a wait that was freed is history: the row is added', () => {
    const upper = task('F2', {
      dependsOn: [{ task: { id: 'F1' }, until: 'build-after', freedAt: '2026-12-01T00:00:00.000Z' } as BoardDependency],
    });
    expect(changeOf(upper, 'o/r into b', [lowerOn()]).add).toEqual([target]);
  });

  test('adds nothing for a wait the lead waived on purpose (undepend)', () => {
    expect(changeOf(task('F2'), 'o/r into b', [lowerOn()], [{ id: 'F1' }]).add).toEqual([]);
  });

  test('takes a row out only when its spec no longer names a branch the task it waits on works on', () => {
    const upper = task('F2', { dependsOn: [row('F1')] });
    expect(changeOf(upper, 'o/r into b', [lowerOn()]).remove).toEqual([]);
    expect(changeOf(upper, 'o/r into other', [lowerOn()]).remove).toEqual([{ id: 'F1' }]);
    expect(changeOf(upper, 'o/r', [lowerOn()]).remove).toEqual([{ id: 'F1' }]);
  });

  test('a lower task found by its PR head only (no linked branch) is taken out the same way it was put in', () => {
    const headOnly = task('F1', { links: links(null, pr(1, 'open', { head: 'b' })) });
    const upper = task('F2', { dependsOn: [row('F1')] });
    expect(changeOf(upper, 'o/r into b', [headOnly]).remove).toEqual([]);
    expect(changeOf(upper, 'o/r', [headOnly]).remove).toEqual([{ id: 'F1' }]);
  });

  test('a lower task whose linked branch differs from its PR head stays while the spec names either: no flapping', () => {
    const both = task('F1', { links: links('feature/a', pr(1, 'open', { head: 'feature/a-2' })) });
    const upper = task('F2', { dependsOn: [row('F1')] });
    expect(changeOf(upper, 'o/r into feature/a-2', [both]).remove).toEqual([]);
    expect(changeOf(upper, 'o/r into feature/a', [both]).remove).toEqual([]);
    expect(changeOf(upper, 'o/r into feature/a-2', [both]).add).toEqual([]);
  });

  test('keeps a row whose lower task the board cannot read, one whose change merged, and one a person wrote', () => {
    const merged = task('F3', { links: links(null, pr(3, 'merged')) });
    const upper = task('F2', { dependsOn: [row('F1'), row('F3'), row('F4', 'by hand')] });
    expect(changeOf(upper, 'o/r', [merged, task('F4', { links: links('x') })]).remove).toEqual([]);
  });

  test('a row on a lower task that was dropped stays while the spec still names it: dangling, never silently open', () => {
    const dropped = task('F1', {
      links: links('b'),
      dropped: { reason: 'no', at: '2026-12-01T00:00:00.000Z' } as never,
    });
    const upper = task('F2', { dependsOn: [row('F1')] });
    expect(changeOf(upper, 'o/r into b', [dropped]).remove).toEqual([]);
  });
});

describe('stackedOn is the one answer: the sweep’s add, its remove and the merge gate agree', () => {
  const url = (n: number): string => `https://github.com/o/r/pull/${String(n)}`;
  /** The gate's stack waits for the upper task's PR (number 2), and the sweep's add and remove, on one board. */
  const decide = (upper: Task, repos: string, board: readonly Task[]) => {
    const said = says(upper, repos);
    const all = index(said, ...board);
    const found = stackedOn(said, all);
    if (!found.ok) throw new Error(found.problem);
    const change = stackChange(said, found, all, []);
    const gate = mergeGateOf(url(2), { index: all, laneSets: NO_LANES, unreadable: [] })?.waits.filter(
      wait => wait.until === STACK_KIND,
    );
    return {
      targets: found.targets.map(each => each.on.id),
      add: change.add.map(each => each.on.id),
      remove: change.remove.map(each => each.id),
      gate: gate?.map(wait => wait.on.id),
    };
  };
  const above = (extra: Partial<Task> = {}): Task =>
    task('F2', { links: links(null, pr(2, 'open', { head: 'up' })), ...extra });

  test('a stack named by a linked branch, by a PR head, or by both: all three say the same', () => {
    for (const lower of [
      task('F1', { links: links('b') }),
      task('F1', { links: links(null, pr(1, 'open', { head: 'b' })) }),
      task('F1', { links: links('b', pr(1, 'open', { head: 'b' })) }),
    ]) {
      expect(decide(above(), 'o/r into b', [lower])).toEqual({
        targets: ['F1'],
        add: ['F1'],
        remove: [],
        gate: ['F1'],
      });
      expect(decide(above({ dependsOn: [row('F1')] }), 'o/r into b', [lower])).toEqual({
        targets: ['F1'],
        add: [],
        remove: [],
        gate: ['F1'],
      });
    }
  });

  test('a spec that stops naming the base: no target, the stored row goes (it holds the gate only until the sweep takes it out)', () => {
    const lower = task('F1', { links: links(null, pr(1, 'open', { head: 'b' })) });
    expect(decide(above({ dependsOn: [row('F1')] }), 'o/r', [lower])).toEqual({
      targets: [],
      add: [],
      remove: ['F1'],
      gate: ['F1'],
    });
    expect(decide(above(), 'o/r', [lower])).toEqual({ targets: [], add: [], remove: [], gate: [] });
  });

  test('a linked branch that differs from the PR head: either name stacks, and the gate holds on both', () => {
    const lower = task('F1', { links: links('feature/a', pr(1, 'open', { head: 'feature/a-2' })) });
    for (const base of ['feature/a', 'feature/a-2'])
      expect(decide(above({ dependsOn: [row('F1')] }), `o/r into ${base}`, [lower])).toEqual({
        targets: ['F1'],
        add: [],
        remove: [],
        gate: ['F1'],
      });
  });

  test('the gate holds with NO stored row, whatever stands in its place: a person’s freed wait, a spent build-after', () => {
    const lower = workTask(
      { milestones: { builtAt: '2026-12-01T00:00:00.000Z' } },
      { id: 'F1', links: links('b', pr(1)) },
    );
    const freed = { task: { id: 'F1' }, until: 'conflict', freedAt: '2026-12-01T00:00:00.000Z' } as BoardDependency;
    const spent = { task: { id: 'F1' }, until: 'build-after' } as BoardDependency;
    for (const dependsOn of [[], [freed], [spent]])
      expect(decide(above({ dependsOn }), 'o/r into b', [lower]).gate).toEqual(['F1']);
  });

  test('a lower task that merged holds nothing; undepend and an owner override on the stack wait waive the live hold', () => {
    const merged = task('F1', { links: links('b', pr(1, 'merged')) });
    expect(decide(above(), 'o/r into b', [merged]).gate).toEqual([]);
    const lower = task('F1', { links: links('b', pr(1)) });
    expect(
      decide(above({ facts: { ...NO_FACTS, released: [{ id: 'F1' as never }] } }), 'o/r into b', [lower]).gate,
    ).toEqual([]);
    const overridden = row('F1', STACK_ROW_NOTE, {
      override: { by: 'owner', reason: 'go', at: '2026-12-01T00:00:00.000Z' },
    });
    expect(decide(above({ dependsOn: [overridden] }), 'o/r into b', [lower]).gate).toEqual([]);
  });

  test('the same PR, and a lower task riding the same merge, are no stack hold', () => {
    const lower = task('F1', { links: links('b', pr(2)) });
    expect(decide(above(), 'o/r into b', [lower]).gate).toEqual([]);
  });

  test('a Repos section that cannot be read, or an ambiguous base, names nothing for the gate (and says why to the sweep)', () => {
    const bad = says(above(), 'o/r into');
    expect(stackedOn(bad, index(bad))).toMatchObject({ ok: false });
    expect(mergeGateOf(url(2), { index: index(bad), laneSets: NO_LANES, unreadable: [] })?.waits).toEqual([]);
    const lowers = [task('F1', { links: links('b') }), task('F3', { links: links('b') })];
    const ambiguous = says(above(), 'o/r into b');
    expect(stackedOn(ambiguous, index(ambiguous, ...lowers))).toMatchObject({ ok: false });
  });

  test('a task with no spec text is stacked on nothing', () => {
    const bare = task('F2');
    expect(stackedOn(bare, index(bare, task('F1', { links: links('b') })))).toEqual({
      ok: true,
      targets: [],
      named: new Set(),
    });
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

describe('mergeGateReading: the gate reads the spec text of its merge unit', () => {
  const url = (n: number): string => `https://github.com/o/r/pull/${String(n)}`;
  /** A list read of a task: the spec summary only, never the text. */
  const listed = (full: Task): Task => {
    const { markdown: _text, ...summary } = full.work?.spec ?? { version: 1, markdown: '' };
    return { ...full, work: { ...(full.work as NonNullable<Task['work']>), spec: summary as never } };
  };
  const lower = task('F1', { links: links('b', pr(1)) });
  const upper = says(task('F2', { links: links(null, pr(2)) }), 'o/r into b');

  test('holds the stacked PR although the board it was handed carries no spec text', async () => {
    const store = new MemoryBoardStore([lower, upper]);
    const board = index(lower, listed(upper));
    expect(mergeGateOf(url(2), { index: board, laneSets: NO_LANES, unreadable: [] })?.waits).toEqual([]);
    const answer = await mergeGateReading(url(2), { index: board, laneSets: NO_LANES, unreadable: [] }, store);
    expect(answer?.waits).toEqual([{ card: { id: 'F2' }, on: { id: 'F1' }, until: STACK_KIND }]);
  });

  test('answers a board with no spec to read as it is, and a URL that is no PR with nothing', async () => {
    const plain = task('F3', { links: links(null, pr(3)) });
    const store = new MemoryBoardStore([lower, plain]);
    const read = { index: index(lower, plain), laneSets: NO_LANES, unreadable: [] };
    expect((await mergeGateReading(url(3), read, store))?.waits).toEqual([]);
    expect(await mergeGateReading('https://example.com/x', read, store)).toBeNull();
  });
});
