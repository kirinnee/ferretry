import { describe, expect, it } from 'bun:test';
import { type CardStage, factsOf } from '../../../contract/index.ts';
import { deriveUnits, type UnitTask, unitTasksOf } from '../../../daemon/lib/work/units.ts';
import { boardTask, MACHINE, PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const unitTask = (id: string, over: Partial<Omit<UnitTask, 'id'>> = {}): UnitTask => ({
  id,
  project: 'unfiled',
  stage: 'work',
  files: [],
  waitsOn: [],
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
    const outside: CardStage[] = ['triage', 'discovery', 'spec', 'parked', 'done', 'dropped', 'superseded', 'failed'];
    for (const stage of outside) {
      expect(deriveUnits([unitTask('F1', { stage, files: ['a'] })])).toEqual([]);
      expect(shape([unitTask('F1', { files: ['a'] }), unitTask('F2', { stage, files: ['a'] })])).toEqual([['F1']]);
    }
    for (const stage of ['plans', 'work', 'built', 'proven', 'stalled'] as const)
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

describe('unitTasksOf: the stored tasks as the rule reads them', () => {
  const dependsOn = (id: string, machineId?: string) => ({
    task: machineId === undefined ? { id } : { id, machineId },
    until: 'shipped' as const,
  });

  it('reads stage, files and the waits on this machine’s tasks, each once', () => {
    const tasks = [
      workTask({ stage: 'plans' }, { id: 'F1', files: ['a'], dependsOn: [dependsOn('F2'), dependsOn('F2', MACHINE)] }),
    ];
    expect(unitTasksOf(tasks)).toEqual([{ id: 'F1', project: PROJECT, stage: 'plans', files: ['a'], waitsOn: ['F2'] }]);
  });

  it('leaves out a task with no work block, a wait on another machine, and the waits the daemon wrote for a claim', () => {
    const queued = workTask(
      {},
      {
        id: 'F3',
        dependsOn: [dependsOn('F1'), dependsOn('F2', 'machine-2')],
        facts: { ...factsOf({}), claimWaits: [{ id: 'F1' }] },
      },
    );
    expect(unitTasksOf([boardTask({ id: 'F9' }), queued])).toEqual([
      { id: 'F3', project: PROJECT, stage: 'work', files: [], waitsOn: [] },
    ]);
  });
});
