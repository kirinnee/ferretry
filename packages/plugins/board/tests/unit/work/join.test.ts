import { describe, expect, test } from 'bun:test';
import { joinIntent, type JoinInput, type JoinTask, type JoinTrains } from '../../../daemon/lib/work/join.ts';
import { deriveUnits } from '../../../daemon/lib/work/units.ts';
import { workMergeIdOf } from '../../../contract/work-trains.ts';
import { PROJECT, OTHER_PROJECT } from '../../support/board.ts';

const task = (id: string, files: string[] = [], over: Partial<JoinTask> = {}): JoinTask => ({
  id,
  project: PROJECT,
  files,
  waitsOn: [],
  orderedBy: over.waitsOn ?? [],
  stage: 'work',
  shaped: true,
  running: false,
  ...over,
});
const trains: JoinTrains = {
  positions: tasks =>
    new Map(deriveUnits(tasks).map(unit => [workMergeIdOf(unit.tasks[0] as string), `train-${unit.tasks.length}`])),
};
const input = (tasks: JoinTask[], over: Partial<JoinInput> = {}): JoinInput => ({
  intent: 'F3',
  members: ['F3'],
  tasks,
  replaces: [],
  ...over,
});

describe('a shaped intent joining the graph', () => {
  test('should consider child file claims when the intent spec proposes replacing a goal', () => {
    // Arrange
    const ask = input([task('F1', ['a']), task('F3', [], { stage: 'plans' }), task('F4', ['a'])], {
      members: ['F3', 'F4'],
      replaces: [{ task: 'F1', by: 'F3', source: 'spec', reason: 'The shaped intent replaces this goal' }],
    });
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.invalidations[0]).toMatchObject({ task: 'F1', by: 'F3', source: 'spec' });
    expect(report.units.flatMap(unit => unit.tasks)).toEqual(['F3', 'F4']);
  });
  test('should group a waived wait without restoring its hold or inventing a cycle', () => {
    // Arrange
    const ask = input([
      task('F1', ['a'], { waitsOn: ['F3'], orderedBy: [] }),
      task('F3', ['a'], { waitsOn: ['F1'], orderedBy: [] }),
    ]);
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.waits).toEqual([]);
    expect(report.units[0]?.tasks).toEqual(['F1', 'F3']);
    expect(report.units[0]?.cycle).toEqual([]);
    expect(report.clashes).toHaveLength(1);
  });
  test('should treat identical relative paths in different projects as different files', () => {
    // Arrange
    const ask = input([task('F1', ['a'], { project: OTHER_PROJECT }), task('F3', ['a'])]);
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.clashes).toEqual([]);
    expect(report.waits).toEqual([]);
    expect(report.units[0]?.project).toBe(PROJECT);
    expect(
      joinIntent({ ...ask, replaces: [{ task: 'F1', by: 'F3', source: 'spec', reason: 'new goal' }] }, trains)
        .invalidations,
    ).toEqual([]);
  });
  test('should preserve cross-project waits without coupling two repositories into one unit', () => {
    // Arrange
    const ask = input([task('F1', [], { project: OTHER_PROJECT, waitsOn: ['F3'] }), task('F3')]);
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.waits).toEqual([{ task: 'F1', on: 'F3', reason: 'dependency' }]);
    expect(report.units[0]?.tasks).toEqual(['F3']);
  });
  test('should report a shared file, its wait and the coupled W2 unit without changing inputs', () => {
    // Arrange
    const ask = input([task('F1', ['src/a.ts']), task('F3', ['src'])]);
    const before = structuredClone(ask);
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.clashes).toEqual([{ task: 'F3', on: 'F1', ours: 'src', theirs: 'src/a.ts' }]);
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'file' }]);
    expect(report.units[0]?.tasks).toEqual(['F1', 'F3']);
    expect(report.trains).toEqual([{ group: 'merge-F1', before: 'train-1', after: 'train-2' }]);
    expect(ask).toEqual(before);
  });
  test('should retain existing eligible work even when its shaping record is incomplete', () => {
    // Arrange
    const ask = input([task('F1', ['a'], { shaped: false }), task('F3', ['a'])]);
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.refused).toEqual([]);
    expect(report.clashes).toEqual([{ task: 'F3', on: 'F1', ours: 'a', theirs: 'a' }]);
    expect(report.units[0]?.tasks).toEqual(['F1', 'F3']);
  });
  test('should add only a new unit for disjoint work and keep unaffected train positions', () => {
    // Arrange + Act
    const report = joinIntent(input([task('F1', ['a']), task('F3', ['b'])]), trains);
    // Assert
    expect(report.units.map(unit => unit.id)).toEqual(['unit-F3']);
    expect(report.clashes).toEqual([]);
    expect(report.waits).toEqual([]);
    expect(report.trains).toEqual([{ group: 'merge-F3', before: null, after: 'train-1' }]);
  });
  test('should refuse the entire intent before deriving anything when a member is missing or unshaped', () => {
    // Arrange + Act
    const forbidden: JoinTrains = {
      positions: () => {
        throw new Error('must not compute a train');
      },
    };
    const report = joinIntent(input([task('F3', ['a'], { shaped: false })], { members: ['F3', 'F4'] }), forbidden);
    // Assert
    expect(report.refused).toEqual([
      { task: 'F3', reason: 'unshaped' },
      { task: 'F4', reason: 'missing' },
    ]);
    expect(report.units).toEqual([]);
    expect(report.trains).toEqual([]);
  });
  test('should list an explicit overlapping spec replacement and require the owner for running work', () => {
    // Arrange + Act
    const report = joinIntent(
      input([task('F1', ['a'], { running: true }), task('F3', ['a'])], {
        replaces: [{ task: 'F1', by: 'F3', source: 'spec', reason: ' Replace the goal ' }],
      }),
      trains,
    );
    // Assert
    expect(report.invalidations).toEqual([
      { unit: 'unit-F1', task: 'F1', by: 'F3', source: 'spec', reason: 'Replace the goal', running: true },
    ]);
    expect(report.approval).toBe('owner');
    expect(report.waits).toEqual([]);
    expect(report.clashes).toHaveLength(1);
    expect(report.trains).toEqual([
      { group: 'merge-F1', before: 'train-1', after: null },
      { group: 'merge-F3', before: null, after: 'train-1' },
    ]);
  });
  test('should accept a lead or owner mark without overlap, ignore invalid marks and deduplicate a victim', () => {
    // Arrange + Act
    const mark = { task: 'F1', by: 'F3', source: 'lead' as const, reason: 'Changed goal' };
    const report = joinIntent(
      input([task('F1', ['a']), task('F2', [], { shaped: false, stage: 'triage' }), task('F3', ['b'])], {
        replaces: [
          { ...mark, task: 'F9' },
          { ...mark, task: 'F2' },
          { ...mark, by: 'F8' },
          { ...mark, reason: ' ' },
          { ...mark, source: 'spec' },
          mark,
          mark,
        ],
      }),
      trains,
    );
    // Assert
    expect(report.invalidations).toHaveLength(1);
    expect(report.invalidations[0]?.source).toBe('lead');
    expect(report.approval).toBe('lead');
    expect(
      joinIntent(input([task('F1'), task('F3')], { replaces: [{ ...mark, source: 'owner' }] }), trains).invalidations[0]
        ?.source,
    ).toBe('owner');
  });
  test('should report dependencies both ways, collapse duplicate edges and preserve old-on-new file ordering', () => {
    // Arrange + Act
    const report = joinIntent(
      input([
        task('F1', ['a'], { waitsOn: ['F3', 'F3'] }),
        task('F2'),
        task('F3', ['a'], { waitsOn: ['F2', 'F2', 'F9'] }),
      ]),
      trains,
    );
    // Assert
    expect(report.waits).toEqual([
      { task: 'F1', on: 'F3', reason: 'dependency' },
      { task: 'F3', on: 'F2', reason: 'dependency' },
    ]);
    expect(report.units[0]?.tasks).toEqual(['F2', 'F3', 'F1']);
  });
  test('should retain a new-on-old dependency, remove waits on replaced work and report existing loops', () => {
    // Arrange + Act
    const report = joinIntent(
      input([
        task('F1', ['a'], { waitsOn: ['F2'] }),
        task('F2', [], { waitsOn: ['F1'] }),
        task('F3', ['a'], { waitsOn: ['F1'] }),
      ]),
      trains,
    );
    // Assert
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'dependency' }]);
    expect(report.units[0]?.cycle).toEqual(['F1', 'F2', 'F3']);
    const replaced = joinIntent(
      input([task('F1'), task('F3', [], { waitsOn: ['F1'] })], {
        replaces: [{ task: 'F1', by: 'F3', source: 'owner', reason: 'No longer needed' }],
      }),
      trains,
    );
    expect(replaced.units[0]?.links).toEqual([]);
  });
  test('should couple multiple shaped steps, ignore inactive old tasks and give stable output across task input order', () => {
    // Arrange + Act
    const ask = input([task('F1', ['a'], { stage: 'done' }), task('F3', ['b', 'b']), task('F4', ['b'])], {
      members: ['F3', 'F4'],
    });
    // Assert
    expect(joinIntent(ask, trains)).toEqual(joinIntent({ ...ask, tasks: [...ask.tasks].reverse() }, trains));
    expect(joinIntent(ask, trains).units[0]?.tasks).toEqual(['F3', 'F4']);
  });
  test('should terminate dependency walks through cycles unrelated to the clashing unit', () => {
    // Arrange + Act
    const report = joinIntent(
      input([task('F1', ['a'], { waitsOn: ['F2'] }), task('F2', [], { waitsOn: ['F1'] }), task('F3', ['a'])]),
      trains,
    );
    // Assert
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'file' }]);
  });
  test('should transfer old dependents to the replacement instead of silently releasing their waits', () => {
    // Arrange
    const ask = input(
      [
        task('F1', ['a']),
        task('F2', ['b'], { waitsOn: ['F1'] }),
        task('F3', ['a']),
        task('F4', ['c'], { waitsOn: ['F1'] }),
      ],
      {
        members: ['F3', 'F4'],
        replaces: [{ task: 'F1', by: 'F3', source: 'spec', reason: 'new goal' }],
      },
    );
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.waits).toEqual([{ task: 'F2', on: 'F3', reason: 'dependency' }]);
    expect(report.units[0]?.tasks).toEqual(['F3', 'F2', 'F4']);
    expect(report.units[0]?.links).toContainEqual({ kind: 'wait', task: 'F4', on: 'F3' });
  });
  test('should require the owner when another step of the invalidated unit is running', () => {
    // Arrange
    const ask = input([task('F1', ['a']), task('F2', ['a'], { running: true }), task('F3', ['a'])], {
      replaces: [{ task: 'F1', by: 'F3', source: 'spec', reason: 'new goal' }],
    });
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.invalidations[0]?.running).toBe(true);
    expect(report.approval).toBe('owner');
  });
  test('should consider already-proposed file waits before adding another that would reverse their order', () => {
    // Arrange
    const ask = input(
      [
        task('F1', ['a'], { waitsOn: ['F4'] }),
        task('F2', ['b'], { waitsOn: ['F3'] }),
        task('F3', ['a']),
        task('F4', ['b']),
      ],
      { members: ['F3', 'F4'] },
    );
    // Act
    const report = joinIntent(ask, trains);
    // Assert
    expect(report.waits).toEqual([
      { task: 'F1', on: 'F4', reason: 'dependency' },
      { task: 'F2', on: 'F3', reason: 'dependency' },
      { task: 'F3', on: 'F1', reason: 'file' },
    ]);
    expect(report.units[0]?.cycle).toEqual([]);
    expect(report.units[0]?.tasks).toEqual(['F4', 'F1', 'F3', 'F2']);
  });
});
