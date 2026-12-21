import { describe, expect, test } from 'bun:test';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { factsOf } from '../../../contract/index.ts';
import { joinIntent, type JoinInput } from '../../../daemon/lib/work/join.ts';
import { OTHER_PROJECT, MACHINE } from '../../support/board.ts';
import { JOIN_AT, joinBoard, joinTask, noJoinTrains } from '../../support/join.ts';

const input = (tasks: Task[], over: Partial<JoinInput> = {}): JoinInput => ({
  intent: 'F3',
  board: joinBoard(tasks),
  running: new Set(),
  replaces: [],
  now: JOIN_AT,
  ...over,
});
const mark = { task: 'F1', by: 'F3', reason: 'The new goal supersedes this work', source: 'spec' as const };

describe('join simulation using the board rules', () => {
  test('keeps referenced tasks outside the indexed W2 stage read as graph facts, without inventing planning members', async () => {
    const tasks = [joinTask('F1'), joinTask('F3')];
    const report = await joinIntent(
      input(tasks, { board: joinBoard(tasks, { unitIds: new Set(['F3']) }) }),
      noJoinTrains,
    );
    expect(report.units[0]?.tasks).toEqual(['F3']);
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'file' }]);
  });
  test('R1: previews an approved unsplit spec before its live prerequisite permits starting work', async () => {
    const source = [
      joinTask('F1'),
      joinTask('F3', { stage: 'spec' }, { dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] }),
    ];
    const before = structuredClone(source);
    const report = await joinIntent(input(source), noJoinTrains);
    expect(report.refused).toEqual([]);
    expect(report.units.flatMap(unit => unit.tasks)).toContain('F3');
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'dependency' }]);
    expect(source).toEqual(before);
    expect(source[1]?.work?.stage).toBe('spec');
  });
  test('R1: closed legacy children do not make their shaped parent unshaped', async () => {
    const report = await joinIntent(
      input([joinTask('F3'), joinTask('F4', {}, { parent: { id: 'F3' }, laneId: 'closed', work: undefined })]),
      noJoinTrains,
    );
    expect(report.refused).toEqual([]);
    expect(report.units.flatMap(unit => unit.tasks)).toEqual(['F3']);
  });
  test('R2: refuses a file cycle through a spec-stage task outside W2 units', async () => {
    const tasks = [
      joinTask('F1', {}, { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
      joinTask('F2', { stage: 'spec' }, { files: [], dependsOn: [{ task: { id: 'F3' }, until: 'shipped' }] }),
      joinTask('F3'),
    ];
    const report = await joinIntent(input(tasks), noJoinTrains);
    expect(report.refused).toEqual([
      { task: 'F3', reason: 'cycle', message: '&F1 already waits on this task (&F3 -> &F1 -> &F2 -> &F3)' },
    ]);
    expect(report.waits).toEqual([]);
    expect(report.units).toEqual([]);
  });
  test('R2: refuses a replacement cycle across project and planning-unit boundaries', async () => {
    const tasks = [
      joinTask('F1'),
      joinTask(
        'F2',
        {},
        { projectId: OTHER_PROJECT, files: ['else'], dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] },
      ),
      joinTask('F3', {}, { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
    ];
    const report = await joinIntent(input(tasks, { replaces: [mark] }), noJoinTrains);
    expect(report.refused[0]?.reason).toBe('cycle');
    expect(report.refused[0]?.message).toContain('F3');
    expect(report.invalidations).toEqual([]);
  });
  test('R3: counts a legacy active PR claimant through the canonical queue', async () => {
    const report = await joinIntent(
      input([joinTask('F1', {}, { work: undefined, laneId: 'doing' }), joinTask('F3')]),
      noJoinTrains,
    );
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'file' }]);
    expect(report.clashes).toEqual([{ task: 'F3', on: 'F1', ours: 'src/a.ts', theirs: 'src/a.ts' }]);
  });
  test('R3: overridden spec-after still queues, but a deliberate file release stays waived', async () => {
    const incoming = joinTask(
      'F3',
      {},
      {
        dependsOn: [
          { task: { id: 'F1' }, until: 'spec-after', override: { by: 'owner', at: JOIN_AT, reason: 'spec only' } },
        ],
      },
    );
    const report = await joinIntent(input([joinTask('F1'), incoming]), noJoinTrains);
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'file' }]);
    const waived = { ...incoming, facts: { ...factsOf(incoming), released: [{ id: 'F1' }] } };
    expect((await joinIntent(input([joinTask('F1'), waived]), noJoinTrains)).waits).toEqual([]);
    const shipWaived = { ...incoming, dependsOn: incoming.dependsOn.map(row => ({ ...row, until: 'shipped' })) };
    expect((await joinIntent(input([joinTask('F1'), shipWaived]), noJoinTrains)).waits).toEqual([]);
  });
  test('lists explicit spec/lead replacements, retargets dependent waits, and requires owner yes for any running unit member', async () => {
    const tasks = [
      joinTask('F1'),
      joinTask('F2', {}, { assignee: 'worker' }),
      joinTask('F3'),
      joinTask(
        'F4',
        {},
        {
          projectId: OTHER_PROJECT,
          files: [],
          dependsOn: [{ task: { id: 'F1', machineId: MACHINE }, until: 'released' }],
        },
      ),
    ];
    const ask = input(tasks, { replaces: [mark, mark], running: new Set(['worker']) });
    const report = await joinIntent(ask, noJoinTrains);
    expect(report.invalidations).toHaveLength(1);
    expect(report.invalidations[0]).toMatchObject({ ...mark, running: true });
    expect(report.approval).toBe('owner');
    expect(report.waits).toContainEqual({ task: 'F4', on: 'F3', reason: 'dependency' });
    expect(tasks[3]?.dependsOn[0]?.task.id).toBe('F1');
    const disjoint = [joinTask('F1', {}, { files: ['old'] }), joinTask('F3', {}, { files: ['new'] })];
    await expect(joinIntent(input(disjoint, { replaces: [mark] }), noJoinTrains)).rejects.toThrow('overlapping');
    expect(
      (await joinIntent(input(disjoint, { replaces: [{ ...mark, source: 'owner' }] }), noJoinTrains)).invalidations[0]
        ?.source,
    ).toBe('owner');
    await expect(joinIntent(input(disjoint, { replaces: [{ ...mark, by: 'F9' }] }), noJoinTrains)).rejects.toThrow(
      'incoming author',
    );
    await expect(joinIntent(input(disjoint, { replaces: [{ ...mark, reason: ' ' }] }), noJoinTrains)).rejects.toThrow(
      'reason',
    );
  });
  test('preserves whole-graph remote waits and disjoint existing units, and reports waits in both directions', async () => {
    const tasks = [
      joinTask(
        'F1',
        {},
        {
          files: ['old'],
          dependsOn: [
            { task: { id: 'F3' }, until: 'shipped' },
            { task: { id: 'F3', machineId: 'elsewhere' }, until: 'released' },
          ],
        },
      ),
      joinTask('F3', {}, { files: ['new'] }),
    ];
    const seen: unknown[] = [];
    const report = await joinIntent(input(tasks), async (board, at) => {
      seen.push([board.index.get({ id: 'F1' })?.dependsOn, at]);
      return { unreadable: [], positions: new Map() };
    });
    expect(report.units[0]?.tasks).toEqual(['F3', 'F1']);
    expect(report.waits).toEqual([{ task: 'F1', on: 'F3', reason: 'dependency' }]);
    expect(seen).toEqual([
      [tasks[0]?.dependsOn, JOIN_AT],
      [tasks[0]?.dependsOn, JOIN_AT],
    ]);
  });
  test('refuses missing, finished, unreadable and unshaped snapshots before asking trains', async () => {
    const forbidden = async (): Promise<never> => {
      throw new Error('must not project');
    };
    expect((await joinIntent(input([]), forbidden)).refused).toEqual([{ task: 'F3', reason: 'missing' }]);
    expect((await joinIntent(input([joinTask('F3', { stage: 'done' })]), forbidden)).refused[0]?.reason).toBe(
      'finished',
    );
    expect((await joinIntent(input([], { board: joinBoard([], { unreadable: ['F9'] }) }), forbidden)).refused).toEqual([
      { task: 'F9', reason: 'unreadable' },
    ]);
    for (const work of [
      { stage: 'triage' },
      { stage: 'parked' },
      { triage: undefined },
      { spec: undefined },
    ] as Partial<WorkBlock>[]) {
      expect((await joinIntent(input([joinTask('F3', work)]), forbidden)).refused[0]?.reason).toBe('unshaped');
    }
    const report = await joinIntent(input([joinTask('F3')]), async () => ({
      unreadable: ['F8'],
      positions: new Map(),
    }));
    expect(report.refused).toEqual([{ task: 'F8', reason: 'unreadable' }]);
  });
  test('names per-PR train moves, additions and removals, without interpreting an unreadable projection', async () => {
    const report = await joinIntent(input([joinTask('F1'), joinTask('F3')]), async board => ({
      unreadable: [],
      positions: new Map(
        board.index.get({ id: 'F3' }) === undefined
          ? [['example/work#1', { url: 'https://github.com/example/work/pull/1', train: 'train-1' }]]
          : [['example/work#3', { url: 'https://github.com/example/work/pull/3', train: 'train-1' }]],
      ),
    }));
    expect(report.trains).toEqual([
      { pr: 'example/work#1', url: 'https://github.com/example/work/pull/1', before: 'train-1', after: null },
      { pr: 'example/work#3', url: 'https://github.com/example/work/pull/3', before: null, after: 'train-1' },
    ]);
  });
  test('snapshot iteration order does not change the impact', async () => {
    const tasks = [joinTask('F1'), joinTask('F3'), joinTask('F4', {}, { parent: { id: 'F3' } })];
    expect(await joinIntent(input(tasks), noJoinTrains)).toEqual(
      await joinIntent(input([...tasks].reverse()), noJoinTrains),
    );
  });
});
