import { describe, expect, test } from 'bun:test';
import { NO_FACTS, type PrLink, type Task, workSpecOf } from '../../../contract/index.ts';
import { type WorkTrainsReport, WorkTrainsReportSchema } from '../../../contract/work-trains.ts';
import { BoardIndex, type LaneSets } from '../../../daemon/lib/board/graph.ts';
import { composeTrains } from '../../../daemon/lib/work/trains.ts';
import { isReadyToMerge, trainGroupsOf, WorkTrainsRead } from '../../../daemon/lib/work/trains-read.ts';
import { MACHINE, MemoryBoardStore, PROJECT, OTHER_PROJECT, oldQuickLanes } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const pr = (number: number, over: Partial<PrLink> = {}): PrLink => ({
  url: `https://github.com/o/r/pull/${String(number)}`,
  number,
  repo: 'o/r',
  state: 'open',
  draft: false,
  checks: 'passing',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: '2026-12-20T09:00:00.000Z',
  ...over,
});
const links = (branch: string | null, ...prs: PrLink[]): Task['links'] => ({ prs, branch, commits: [], docs: [] });
const task = (
  id: string,
  stage: Task['work'] extends infer W ? (W extends { stage: infer S } ? S : never) : never,
  over: Partial<Task> = {},
): Task => workTask({ stage }, { id, ...over });
/** A task being made whose pull request(s) are open, not drafts, with passing checks. */
const ready = (id: string, n: number, over: Partial<Task> = {}): Task =>
  task(id, 'work', { links: links(null, pr(n)), ...over });
const waitOn = (id: string, until = 'shipped', over: object = {}): Task['dependsOn'][number] =>
  ({ task: { id }, until, ...over }) as Task['dependsOn'][number];

const LANES: LaneSets = new Map([[PROJECT, oldQuickLanes()]]);
const groupsOf = (...tasks: Task[]) =>
  trainGroupsOf({ index: new BoardIndex(tasks, MACHINE), laneSets: LANES, unreadable: [] });
const plan = (...tasks: Task[]) => composeTrains(groupsOf(...tasks), 12);
const where = (tasks: ReturnType<typeof plan>) => tasks.trains.map(train => train.tasks);

describe('isReadyToMerge', () => {
  test('a task being made with an open, finished, green pull request is ready', () => {
    expect(isReadyToMerge(ready('F1', 1))).toBe(true);
    expect(isReadyToMerge(task('F1', 'work', { links: links(null, pr(1), pr(2, { state: 'merged' })) }))).toBe(true);
  });

  test('no open pull request, a draft, checks that are not passing, or another stage is not ready', () => {
    expect(isReadyToMerge(task('F1', 'work'))).toBe(false);
    expect(isReadyToMerge(task('F1', 'work', { links: links(null, pr(1, { state: 'closed' })) }))).toBe(false);
    expect(isReadyToMerge(task('F1', 'work', { links: links(null, pr(1, { draft: true })) }))).toBe(false);
    for (const checks of ['none', 'pending', 'failing'] as const)
      expect(isReadyToMerge(task('F1', 'work', { links: links(null, pr(1, { checks })) }))).toBe(false);
    expect(isReadyToMerge(task('F1', 'work', { links: links(null, pr(1), pr(2, { checks: 'pending' })) }))).toBe(false);
    expect(isReadyToMerge(task('F1', 'plans', { links: links(null, pr(1)) }))).toBe(false);
    expect(isReadyToMerge(workTask({}, { id: 'F1', links: links(null, pr(1)), work: undefined }))).toBe(false);
  });
});

describe('what merges together is the merge gate’s unit (r1 probes 1)', () => {
  test('two cards on one green PR with a build-after on a card still in spec are ONE group, held whole', () => {
    const both = plan(
      ready('F1', 1, { files: ['a.ts'] }),
      ready('F2', 1, { files: ['b.ts'], dependsOn: [waitOn('F9')] }),
      task('F9', 'spec'),
    );
    expect(both.trains).toEqual([]);
    expect(both.held).toHaveLength(1);
    expect(both.held[0]).toMatchObject({
      group: 'merge-F1',
      tasks: ['F1', 'F2'],
      why: { kind: 'open-wait', task: 'F2', on: 'F9' },
    });
  });

  test('13 cards on one green PR are one placement on one train', () => {
    const cards = Array.from({ length: 13 }, (_, at) =>
      ready(`F${String(at + 1)}`, 1, { files: [`f${String(at)}.ts`] }),
    );
    const result = plan(...cards);
    expect(result.trains).toHaveLength(1);
    expect(result.trains[0]?.prs).toEqual(['https://github.com/o/r/pull/1']);
    expect(result.trains[0]?.tasks).toHaveLength(13);
    expect(result.held).toEqual([]);
  });

  test('a card with PRs in two repos is one group, so a PR is never on two trains', () => {
    const result = plan(
      task('F1', 'work', {
        links: links(null, pr(1), pr(2, { repo: 'o/other', url: 'https://github.com/o/other/pull/2' })),
      }),
    );
    expect(result.trains).toHaveLength(1);
    expect(result.trains[0]?.prs).toHaveLength(2);
  });

  test('cards on separate PRs are separate groups that ride together when nothing joins them', () => {
    expect(where(plan(ready('F1', 1, { files: ['a'] }), ready('F2', 2, { files: ['b'] })))).toEqual([['F1', 'F2']]);
  });
});

describe('a prerequisite goes ahead only when its merge supplies the event (r1 probe 1, reverse)', () => {
  test('a build-after across separate PRs puts the prerequisite on an earlier train', () => {
    const result = plan(ready('F1', 1, { dependsOn: [waitOn('F2')] }), ready('F2', 2));
    expect(where(result)).toEqual([['F2'], ['F1']]);
  });

  test('a release-after, a decision or a proven-after across separate PRs holds the waiter: merging cannot free it', () => {
    for (const until of ['release-after', 'proven-after', 'done-after']) {
      const result = plan(ready('F1', 1, { dependsOn: [waitOn('F2', until)] }), ready('F2', 2));
      expect(where(result)).toEqual([['F2']]);
      expect(result.held.map(held => held.why)).toEqual([{ kind: 'open-wait', task: 'F1', on: 'F2' }]);
    }
  });

  test('after the prerequisite merged, the original event still holds the waiter, as the gate says', () => {
    const merged = task('F2', 'built', {
      links: links(null, pr(2, { state: 'merged', mergedAt: '2026-12-20T09:00:00.000Z', mergeSha: 'a'.repeat(40) })),
    });
    const result = plan(ready('F1', 1, { dependsOn: [waitOn('F2', 'release-after')] }), merged);
    expect(result.trains).toEqual([]);
    expect(result.held.map(held => held.why)).toEqual([{ kind: 'open-wait', task: 'F1', on: 'F2' }]);
  });

  test('a wait on a task nobody ships, in spec or unreadable, holds the group', () => {
    expect(plan(ready('F1', 1, { dependsOn: [waitOn('F9')] }), task('F9', 'spec')).held).toHaveLength(1);
    expect(plan(ready('F1', 1, { dependsOn: [waitOn('F404')] })).held).toHaveLength(1);
  });

  test('a wait on a task of another machine holds the group (it rides no train of this board)', () => {
    const remote = ready('F1', 1, { dependsOn: [{ task: { id: 'F5', machineId: 'machine-2' }, until: 'shipped' }] });
    expect(plan(remote).trains.length + plan(remote).held.length).toBe(1);
  });

  test('the clash queue’s wait orders two cards that claim one file: the one that claimed first rides first', () => {
    const first = ready('F2', 2, { files: ['src/a.ts'], createdAt: '2026-12-01T09:00:00.000Z' });
    const later = ready('F1', 1, { files: ['src/a.ts'], createdAt: '2026-12-20T09:00:00.000Z' });
    expect(where(plan(later, first))).toEqual([['F2'], ['F1']]);
  });
});

describe('E23’s stack resolution, before and after the keeper writes its row (r1 probe 2)', () => {
  const lower = (): Task => ready('F2', 2, { links: links('base', pr(2)) });
  const upper = (over: Partial<Task> = {}): Task => {
    const base = ready('F1', 1, over);
    return {
      ...base,
      work: {
        ...(base.work as NonNullable<Task['work']>),
        kind: 'make',
        spec: workSpecOf({ version: 1, markdown: '# Make spec\n\n## Repos\n\no/r into base\n' }),
      },
    };
  };

  test('before the keeper has written the row, the base still rides first', () => {
    expect(where(plan(upper(), lower()))).toEqual([['F2', 'F1']]);
  });

  test('with the keeper’s stack-after row the base rides first too', () => {
    const row = {
      task: { id: 'F2' },
      until: 'stack-after',
      freedBy: 'merged',
      note: 'stack: the spec names the branch of the task below',
    };
    expect(where(plan(upper({ dependsOn: [row as never] }), lower()))).toEqual([['F2', 'F1']]);
  });

  test('a stack the lead waived is no stack: the two ride as they are', () => {
    const waived = upper({ files: ['x'] });
    const withWaiver: Task = { ...waived, facts: { ...NO_FACTS, released: [{ id: 'F2' as never }] } };
    const result = plan(withWaiver, lower());
    expect(result.trains).toHaveLength(1);
    expect(result.trains[0]?.groups.map(group => group.passed)).toEqual([[], []]);
  });

  test('a spec whose Repos cannot be read refuses the stack: nothing is drawn, nothing breaks', () => {
    const broken = upper();
    const bad: Task = {
      ...broken,
      work: {
        ...(broken.work as NonNullable<Task['work']>),
        spec: workSpecOf({ version: 1, markdown: '# Make spec\n\n## Repos\n\n- o/r into\n' }),
      },
    };
    expect(plan(bad, lower()).trains).toHaveLength(1);
  });
});

describe('legacy blockers read through the project’s real lane sets (r1 probe 3)', () => {
  const legacy = (laneId: string): Task => workTask({}, { id: 'F2', laneId, work: undefined });

  test('a blocker in an active lane holds the wait; in the closed lane the wait is freed', () => {
    const waiter = ready('F1', 1, { dependsOn: [waitOn('F2')] });
    expect(plan(waiter, legacy('doing')).held.map(held => held.why)).toEqual([
      { kind: 'open-wait', task: 'F1', on: 'F2' },
    ]);
    const freed = plan(waiter, legacy('closed'));
    expect(where(freed)).toEqual([['F1']]);
    expect(freed.held).toEqual([]);
  });
});

describe('the size cap and the work unit (r1 probe 4)', () => {
  test('13 cards claiming one file, each on its own green PR, are one work unit over the cap: all held, none let through', () => {
    const cards = Array.from({ length: 13 }, (_, at) => ready(`F${String(at + 1)}`, at + 1, { files: ['shared.ts'] }));
    const result = plan(...cards);
    expect(result.trains).toEqual([]);
    expect(result.held).toHaveLength(13);
    expect(result.held.every(held => held.why.kind === 'oversize' && held.why.size === 13 && held.why.cap === 12)).toBe(
      true,
    );
  });

  test('12 of them fit', () => {
    const cards = Array.from({ length: 12 }, (_, at) => ready(`F${String(at + 1)}`, at + 1, { files: ['shared.ts'] }));
    expect(plan(...cards).held).toEqual([]);
  });
});

describe('groups name their project, tasks, PRs and files', () => {
  test('a group of one project carries what its tasks claim', () => {
    const [only, ...rest] = groupsOf(
      ready('F1', 1, { files: ['a.ts'] }),
      ready('F2', 2, { projectId: OTHER_PROJECT, files: ['b.ts'] }),
    );
    expect(rest).toHaveLength(1);
    expect(only).toMatchObject({
      id: 'merge-F1',
      project: PROJECT,
      tasks: ['F1'],
      prs: ['https://github.com/o/r/pull/1'],
      files: ['a.ts'],
      building: [],
    });
  });

  test('a dropped task and a task with no open PR are in no group', () => {
    expect(
      groupsOf(ready('F1', 1, { dropped: { reason: 'no', at: '2026-12-20T09:00:00.000Z' } }), task('F2', 'work')),
    ).toEqual([]);
  });

  test('a task that links an open PR and is not ready makes its group wait to be built', () => {
    const result = plan(ready('F1', 1), task('F2', 'work', { links: links(null, pr(1, { checks: 'failing' })) }));
    expect(result.held[0]?.why).toEqual({ kind: 'building', tasks: ['F2'] });
  });
});

describe('WorkTrainsRead', () => {
  const ports = (tasks: readonly Task[]) => ({
    store: new MemoryBoardStore(tasks),
    lanes: { laneSet: async () => oldQuickLanes() },
    machineId: () => MACHINE,
    now: () => '2026-12-20T10:00:00.000Z',
  });

  test('reads the open board once into trains and held groups, and the answer parses as the wire shape', async () => {
    const report: WorkTrainsReport = await new WorkTrainsRead(
      ports([
        ready('F1', 1, { files: ['a'] }),
        ready('F2', 2, { files: ['b'] }),
        task('F3', 'work', { files: ['c'], links: links(null, pr(3, { draft: true })) }),
      ]),
      5,
    ).read();
    expect(WorkTrainsReportSchema.parse(report)).toEqual(report);
    expect(report.cap).toBe(5);
    expect(report.at).toBe('2026-12-20T10:00:00.000Z');
    expect(report.trains.map(train => train.tasks)).toEqual([['F1', 'F2']]);
    expect(report.held.map(held => held.why.kind)).toEqual(['building']);
  });

  test('uses the default cap, a machine id the daemon cannot name, and a board with no lane set; an empty board has nothing', async () => {
    const noLanes = { ...ports([ready('F1', 1)]), lanes: { laneSet: async () => null }, machineId: () => undefined };
    expect((await new WorkTrainsRead(noLanes).read()).trains).toHaveLength(1);
    expect(await new WorkTrainsRead(ports([])).read()).toEqual({
      at: '2026-12-20T10:00:00.000Z',
      cap: 12,
      trains: [],
      held: [],
    });
  });
});

describe('the order of tasks inside a group', () => {
  test('tasks of one number are ordered by the kind letter, the rest by number', () => {
    const [only] = groupsOf(ready('F5', 1), ready('B5', 1), ready('F10', 1), ready('F9', 1));
    expect(only?.tasks).toEqual(['B5', 'F5', 'F9', 'F10']);
  });
});
