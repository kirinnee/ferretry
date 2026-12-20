import { describe, expect, it } from 'bun:test';
import {
  type BoardProjectId,
  type CardPhase,
  type CardStage,
  factsOf,
  type PrLink,
  PrLinkSchema,
  type Task,
} from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { claimsClash, queueBehindClashes } from '../../../daemon/lib/board/clash-queue.ts';
import { deriveUnits, UNIT_READ_STAGES, type UnitTask, unitTasksOf } from '../../../daemon/lib/work/units.ts';
import { boardTask, lanes, MACHINE, OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

/** A task in one line: unless a test says otherwise, every wait it names is also still open (it orders the unit). */
const unitTask = (id: string, over: Partial<Omit<UnitTask, 'id'>> = {}): UnitTask => ({
  id,
  project: 'unfiled',
  stage: 'work',
  files: [],
  waitsOn: [],
  orderedBy: over.waitsOn ?? [],
  ...over,
});

const shape = (tasks: readonly UnitTask[]) => deriveUnits(tasks).map(unit => unit.tasks);

describe('deriveUnits: which tasks one agent builds', () => {
  it('puts two tasks that claim one file in ONE unit, and says which file joined them', () => {
    const units = deriveUnits([
      unitTask('F2', { files: ['src/a.ts'] }),
      unitTask('F1', { files: ['src/a.ts', 'src/b.ts'] }),
    ]);
    expect(units).toEqual([
      {
        id: 'unit-F1',
        project: 'unfiled',
        tasks: ['F1', 'F2'],
        files: ['src/a.ts', 'src/b.ts'],
        links: [{ kind: 'file', tasks: ['F1', 'F2'], path: 'src/a.ts' }],
        cycle: [],
      },
    ]);
  });

  it('puts a chain of waits in ONE unit, built in order whatever the ids are', () => {
    expect(shape([unitTask('F1', { waitsOn: ['F3'] }), unitTask('F2', { waitsOn: ['F1'] }), unitTask('F3')])).toEqual([
      ['F3', 'F1', 'F2'],
    ]);
    expect(deriveUnits([unitTask('F1', { waitsOn: ['F3'] }), unitTask('F3')])[0]?.links).toEqual([
      { kind: 'wait', task: 'F1', on: 'F3' },
    ]);
  });

  it('keeps disjoint tasks apart: two units, in the order of their first task', () => {
    const units = deriveUnits([unitTask('F20', { files: ['src/b.ts'] }), unitTask('F3', { files: ['src/a.ts'] })]);
    expect(units.map(unit => [unit.id, unit.tasks, unit.links])).toEqual([
      ['unit-F3', ['F3'], []],
      ['unit-F20', ['F20'], []],
    ]);
  });

  it('reads a folder as its files: a claim on a folder joins a task claiming a file inside it, and `./` spells the same path', () => {
    expect(shape([unitTask('F1', { files: ['src'] }), unitTask('F2', { files: ['./src/a.ts'] })])).toEqual([
      ['F1', 'F2'],
    ]);
    expect(shape([unitTask('F1', { files: ['src/a.ts'] }), unitTask('F2', { files: ['src/ab.ts'] })])).toEqual([
      ['F1'],
      ['F2'],
    ]);
  });

  it('chains through a middle task: F1 and F3 share nothing but both touch F2', () => {
    const units = deriveUnits([
      unitTask('F1', { files: ['a'] }),
      unitTask('F2', { files: ['a', 'b'] }),
      unitTask('F3', { files: ['b'] }),
    ]);
    expect(units.map(unit => unit.tasks)).toEqual([['F1', 'F2', 'F3']]);
    // One link per union: a spanning tree, never every pair that happens to clash.
    expect(units[0]?.links).toHaveLength(2);
  });

  it('scopes units to a project: the same file name in two projects is two files, and a wait across projects joins nothing', () => {
    const other = 'c7a3e7a1-2f0b-4a53-8f55-7a1d4f5a9e10';
    const units = deriveUnits([
      unitTask('F1', { files: ['src/a.ts'] }),
      unitTask('F2', { project: other, files: ['src/a.ts'] }),
      unitTask('F3', { project: other, waitsOn: ['F1'] }),
    ]);
    expect(units.map(unit => [unit.id, unit.project, unit.tasks, unit.links])).toEqual([
      ['unit-F1', 'unfiled', ['F1'], []],
      ['unit-F2', other, ['F2'], []],
      ['unit-F3', other, ['F3'], []],
    ]);
    // Within the project the same rule still joins.
    expect(
      shape([unitTask('F2', { project: other, files: ['a'] }), unitTask('F4', { project: other, files: ['a'] })]),
    ).toEqual([['F2', 'F4']]);
  });

  it('puts only live tasks in a unit: an unshaped, parked or finished task is in none and joins nothing', () => {
    const outside: CardStage[] = [
      'triage',
      'discovery',
      'spec',
      'parked',
      'stalled',
      'done',
      'dropped',
      'superseded',
      'failed',
    ];
    for (const stage of outside) {
      expect(deriveUnits([unitTask('F1', { stage, files: ['a'] })])).toEqual([]);
      expect(shape([unitTask('F1', { files: ['a'] }), unitTask('F2', { stage, files: ['a'] })])).toEqual([['F1']]);
    }
    for (const stage of ['plans', 'work', 'built', 'proven'] as const)
      expect(shape([unitTask('F1', { stage, files: ['a'] })])).toEqual([['F1']]);
  });

  it('ignores a wait on a task that is in no unit or not on the board', () => {
    expect(shape([unitTask('F1', { waitsOn: ['F2', 'F9'] }), unitTask('F2', { stage: 'spec' })])).toEqual([['F1']]);
  });

  it('names waits that go in a circle instead of dropping the tasks', () => {
    const [unit] = deriveUnits([
      unitTask('F1', { waitsOn: ['F2'] }),
      unitTask('F2', { waitsOn: ['F1'] }),
      unitTask('F3'),
    ]);
    expect(unit?.cycle).toEqual(['F1', 'F2']);
    expect(unit?.tasks).toEqual(['F1', 'F2']);
    expect(deriveUnits([unitTask('F3')])[0]?.cycle).toEqual([]);
  });

  it('answers the same whatever order the tasks come in, and orders ids by number (F9 before F10)', () => {
    const tasks = [
      unitTask('F10', { files: ['a'] }),
      unitTask('F9', { files: ['a'] }),
      unitTask('B100', { files: ['z'] }),
      unitTask('C100', { files: ['z'] }),
    ];
    expect(deriveUnits(tasks)).toEqual(deriveUnits([...tasks].reverse()));
    expect(deriveUnits(tasks).map(unit => unit.id)).toEqual(['unit-F9', 'unit-B100']);
  });

  it('lists the repository root as `.` and each claimed file once', () => {
    expect(deriveUnits([unitTask('F1', { files: ['./', 'a/./b', 'a/b'] })])[0]?.files).toEqual(['.', 'a/b']);
  });
});

describe('deriveUnits: claims are indexed, with the clash queue meaning', () => {
  it('joins a folder claim, a file inside it and the repository root; two folders side by side stay apart', () => {
    expect(shape([unitTask('F1', { files: ['a/b'] }), unitTask('F2', { files: ['a/c'] })])).toEqual([['F1'], ['F2']]);
    expect(
      shape([unitTask('F1', { files: ['a/b'] }), unitTask('F2', { files: ['a'] }), unitTask('F3', { files: ['a/c'] })]),
    ).toEqual([['F1', 'F2', 'F3']]);
    expect(
      shape([unitTask('F1', { files: ['a/b'] }), unitTask('F2', { files: ['./'] }), unitTask('F3', { files: ['z'] })]),
    ).toEqual([['F1', 'F2', 'F3']]);
    expect(shape([unitTask('F1', { files: ['.'] }), unitTask('F2', { files: [''] })])).toEqual([['F1', 'F2']]);
    // A path that climbs out of the repository matches only itself and what sits under it.
    expect(shape([unitTask('F1', { files: ['../x'] }), unitTask('F2', { files: ['x'] })])).toEqual([['F1'], ['F2']]);
    expect(shape([unitTask('F1', { files: ['../x'] }), unitTask('F2', { files: ['../x/y'] })])).toEqual([['F1', 'F2']]);
  });

  it('names the deeper claim as the file that joined two tasks, each pair in task order', () => {
    const [unit] = deriveUnits([unitTask('F2', { files: ['a/b.ts'] }), unitTask('F1', { files: ['a'] })]);
    expect(unit?.links).toEqual([{ kind: 'file', tasks: ['F1', 'F2'], path: 'a/b.ts' }]);
  });

  it('groups exactly as claimsClash does, for every small board of claims', () => {
    const spellings = ['', 'a', 'a/b', 'a/b/c', 'b', 'b/a', 'a/./b', '../a', '../a/b', './'];
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 60; round++) {
      const tasks = Array.from({ length: 2 + next(6) }, (_, at) =>
        unitTask(`F${String(at + 1)}`, {
          files: Array.from({ length: next(3) }, () => spellings[next(spellings.length)] as string),
        }),
      );
      const parent = new Map(tasks.map(task => [task.id, task.id]));
      const find = (id: string): string => (parent.get(id) === id ? id : find(parent.get(id) as string));
      for (const left of tasks)
        for (const right of tasks)
          if (left.id < right.id && left.files.some(a => right.files.some(b => claimsClash(a, b))))
            parent.set(find(left.id), find(right.id));
      const naive = new Map<string, string[]>();
      for (const task of tasks.filter(each => each.files.length > 0))
        naive.set(find(task.id), [...(naive.get(find(task.id)) ?? []), task.id]);
      const expected = [...naive.values()].map(group => [...group].sort()).sort();
      const got = deriveUnits(tasks)
        .map(unit => [...unit.tasks].sort())
        .sort();
      // A task with no claim is a unit of its own in both readings.
      const alone = tasks.filter(each => each.files.length === 0).map(each => [each.id]);
      expect(got).toEqual([...expected, ...alone].sort());
    }
  });

  it('keeps a board of many tasks with many disjoint files apart, one unit each (the speed bound is in the perf tier)', () => {
    const tasks = Array.from({ length: 8 }, (_, at) =>
      unitTask(`F${String(at + 1)}`, {
        files: Array.from({ length: 4 }, (_, file) => `packages/component-${String(at)}/file-${String(file)}.ts`),
      }),
    );
    expect(deriveUnits(tasks)).toHaveLength(8);
  });
});

describe('unitTasksOf: the stored tasks as the rule reads them', () => {
  const dependsOn = (id: string, machineId?: string) => ({
    task: machineId === undefined ? { id } : { id, machineId },
    until: 'shipped' as const,
  });

  it('reads stage, files and the waits on this machine’s tasks, each once', () => {
    const tasks = [
      workTask({ stage: 'plans' }, { id: 'F1', files: ['a'], dependsOn: [dependsOn('F2'), dependsOn('F2', MACHINE)] }),
    ];
    expect(unitTasksOf(tasks)).toEqual([
      { id: 'F1', project: PROJECT, stage: 'plans', files: ['a'], waitsOn: ['F2'], orderedBy: ['F2'] },
    ]);
  });

  it('reads a stalled task at the stage it resumes to: a stalled spec is still an unshaped spec', () => {
    const stalled = (id: string, resumeTo?: CardPhase) =>
      workTask({ stage: 'stalled', ...(resumeTo === undefined ? {} : { resumeTo }) }, { id, files: ['a'] });
    const tasks = [
      workTask({ stage: 'work' }, { id: 'F1', files: ['a'] }),
      stalled('F2', 'spec'),
      stalled('F3', 'plans'),
      stalled('F4', 'work'),
      stalled('F5'),
    ];
    expect(unitTasksOf(tasks).map(task => [task.id, task.stage])).toEqual([
      ['F1', 'work'],
      ['F2', 'spec'],
      ['F3', 'plans'],
      ['F4', 'work'],
      ['F5', 'stalled'],
    ]);
    // Only the shaped ones join: the spec-bound stall and the old row with no resume stage are in no unit.
    expect(shape(unitTasksOf(tasks))).toEqual([['F1', 'F3', 'F4']]);
  });

  it('asks the store for every eligible stage, proven included, and the stalled tasks whose resume stage decides', () => {
    expect([...UNIT_READ_STAGES].sort()).toEqual(['built', 'plans', 'proven', 'stalled', 'work']);
  });

  it('leaves out a task with no work block and a wait on another machine, and keeps the waits the clash queue stored', () => {
    const queued = workTask(
      {},
      {
        id: 'F3',
        dependsOn: [dependsOn('F1'), dependsOn('F2', 'machine-2')],
        facts: { ...factsOf({}), claimWaits: [{ id: 'F1' }] },
      },
    );
    expect(unitTasksOf([boardTask({ id: 'F9' }), queued])).toEqual([
      { id: 'F3', project: PROJECT, stage: 'work', files: [], waitsOn: ['F1'], orderedBy: ['F1'] },
    ]);
  });
});

describe('the waits the clash queue stores (W2 r2)', () => {
  const NEWER = '2026-12-20T09:00:00.000Z';
  const OLDER = '2026-12-01T09:00:00.000Z';
  const context = (tasks: readonly Task[]) => ({
    index: new BoardIndex(tasks, MACHINE),
    laneSets: new Map([[PROJECT as BoardProjectId, lanes()]]),
    now: NEWER,
  });
  const queue = (subject: Task, others: readonly Task[]): Task =>
    queueBehindClashes(subject, subject.files, context([subject, ...others]));
  const prLink = (number: number): PrLink =>
    PrLinkSchema.parse({
      url: `https://github.com/kirinnee/ferretry/pull/${String(number)}`,
      number,
      repo: 'kirinnee/ferretry',
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: OLDER,
    });
  const unitsOf = (tasks: readonly Task[]) => deriveUnits(unitTasksOf(tasks));

  it('a direct clashing claim: F2 claimed src/a.ts first, so the unit is built F2 then F1 whatever the ids say', () => {
    const first = workTask({}, { id: 'F2', files: ['src/a.ts'], createdAt: OLDER });
    const later = queue(workTask({}, { id: 'F1', files: ['src/a.ts'], createdAt: NEWER }), [first]);
    // The production queue wrote the wait: F1 goes behind F2.
    expect(later.dependsOn).toEqual([{ task: { id: 'F2' }, until: 'shipped' }]);
    const [unit, ...rest] = unitsOf([later, first]);
    expect(rest).toEqual([]);
    expect(unit?.tasks).toEqual(['F2', 'F1']);
    expect(unit?.links.map(link => link.kind).sort()).toEqual(['wait']);
  });

  it('a wait through a shipping parent: F3 holds the earlier claim and ships under F2, so F1, F2 and F3 are ONE unit in wait order', () => {
    const parent = workTask(
      {},
      { id: 'F2', laneId: 'implement', links: { prs: [prLink(42)], branch: null, commits: [], docs: [] } },
    );
    const helper = workTask({}, { id: 'F3', parent: { id: 'F2' }, files: ['src/a.ts'], createdAt: OLDER });
    const later = queue(workTask({}, { id: 'F1', files: ['src/a.ts'], createdAt: NEWER }), [parent, helper]);
    // The file belongs to F3 but the wait is on the card that ships it: F2, which claims no file of its own.
    expect(later.dependsOn).toEqual([{ task: { id: 'F2' }, until: 'shipped' }]);
    const units = unitsOf([later, parent, helper]);
    expect(units.map(unit => unit.tasks)).toEqual([['F2', 'F1', 'F3']]);
    expect(units[0]?.links.map(link => link.kind).sort()).toEqual(['file', 'wait']);
  });

  it('a stored wait on a task that is not eligible, or in another project, joins nothing', () => {
    const idle = workTask({ stage: 'spec' }, { id: 'F2', files: ['src/a.ts'], createdAt: OLDER });
    const later = queue(workTask({}, { id: 'F1', files: ['src/a.ts'], createdAt: NEWER }), [idle]);
    expect(unitsOf([later, idle]).map(unit => unit.tasks)).toEqual([['F1']]);
    const other = workTask({}, { id: 'F2', projectId: OTHER_PROJECT, createdAt: OLDER });
    const waiting = workTask({}, { id: 'F1', dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] });
    expect(unitsOf([waiting, other]).map(unit => unit.tasks)).toEqual([['F1'], ['F2']]);
  });
});

describe('the build order reads only the open waits (W2 r3)', () => {
  const later = '2026-12-20T09:00:00.000Z';
  const live = { until: 'shipped' as const };
  const both = (f1: Task['dependsOn'], f2: Task['dependsOn']) =>
    deriveUnits(unitTasksOf([workTask({}, { id: 'F1', dependsOn: f1 }), workTask({}, { id: 'F2', dependsOn: f2 })]));

  it('an owner override on F2 -> F1 and a live wait F1 -> F2: one unit, built F2 then F1, no loop', () => {
    const overridden = {
      task: { id: 'F1' },
      ...live,
      override: { by: 'owner' as const, reason: 'not needed', at: later },
    };
    const [unit, ...rest] = both([{ task: { id: 'F2' }, ...live }], [overridden]);
    expect(rest).toEqual([]);
    expect(unit?.tasks).toEqual(['F2', 'F1']);
    expect(unit?.cycle).toEqual([]);
    // The waived row still says the two belong together.
    expect(unit?.links).toHaveLength(1);
  });

  it('a legacy row with freedAt on F2 -> F1 and a live wait F1 -> F2: the same', () => {
    const freed = { task: { id: 'F1' }, ...live, freedAt: later };
    const [unit] = both([{ task: { id: 'F2' }, ...live }], [freed]);
    expect(unit?.tasks).toEqual(['F2', 'F1']);
    expect(unit?.cycle).toEqual([]);
  });

  it('a wait that is open both ways is still a loop, named and not dropped', () => {
    const [unit] = both([{ task: { id: 'F2' }, ...live }], [{ task: { id: 'F1' }, ...live }]);
    expect(unit?.cycle).toEqual(['F1', 'F2']);
  });

  it('orders by the heap: ready tasks come out in id order whatever order they became ready in', () => {
    const tasks = [
      unitTask('F9'),
      unitTask('F3', { waitsOn: ['F9'] }),
      unitTask('F1', { waitsOn: ['F9'] }),
      unitTask('F20', { waitsOn: ['F9'] }),
      unitTask('F10', { waitsOn: ['F3'] }),
      unitTask('F2', { waitsOn: ['F9'] }),
    ];
    expect(shape(tasks)).toEqual([['F9', 'F1', 'F2', 'F3', 'F10', 'F20']]);
  });
});

describe('the build order reads the LIVE status of each wait (W3 first step, from W2 r4)', () => {
  const wait = (on: string, until: string) => ({ task: { id: on }, until });
  const chain = (
    stages: readonly ['work' | 'built' | 'proven', 'work' | 'built' | 'proven', 'work' | 'built' | 'proven'],
    until: string,
  ) =>
    deriveUnits(
      unitTasksOf([
        workTask({ stage: stages[0] }, { id: 'F1', dependsOn: [wait('F2', until)] }),
        workTask({ stage: stages[1] }, { id: 'F2', dependsOn: [wait('F3', 'shipped')] }),
        workTask({ stage: stages[2] }, { id: 'F3' }),
      ]),
    )[0];

  it('a build-after on a built task is satisfied: it groups but never orders, so F1 is not sent behind F3', () => {
    expect(chain(['work', 'built', 'work'], 'shipped')?.tasks).toEqual(['F1', 'F3', 'F2']);
  });

  it('a proven-after on a proven task is satisfied in the same way', () => {
    expect(chain(['work', 'proven', 'work'], 'proven-after')?.tasks).toEqual(['F1', 'F3', 'F2']);
  });

  it('the same waits still order while their event has not happened', () => {
    expect(chain(['work', 'work', 'work'], 'shipped')?.tasks).toEqual(['F3', 'F2', 'F1']);
    expect(chain(['work', 'built', 'work'], 'proven-after')?.tasks).toEqual(['F3', 'F2', 'F1']);
  });
});
