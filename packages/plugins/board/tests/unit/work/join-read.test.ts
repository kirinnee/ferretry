import { describe, expect, test } from 'bun:test';
import { workSpecOf, type Task, type WorkBlock } from '../../../contract/index.ts';
import { joinTasksOf, WorkJoinRead } from '../../../daemon/lib/work/join-read.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';
import { BoardIndex } from '../../../daemon/lib/board/graph.ts';

const named = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  workTask(
    {
      triage: triage(),
      spec: workSpecOf({ version: 1, markdown: '## Goal\nChange the work\n' }),
      ...work,
    },
    { id, files: ['src/a.ts'], ...over },
  );
const trains = { positions: () => new Map<string, string>() };
const reader = (tasks: Task[], running: string[] = []) =>
  new WorkJoinRead({
    board: async () => ({
      index: new BoardIndex(tasks, tasks[0]?.machineId ?? ''),
      laneSets: new Map(),
      unreadable: [],
    }),
    running: async () => new Set(running),
    now: () => '2026-12-20T10:00:00.000Z',
    trains: () => trains,
  });

describe('the join read from stored work facts', () => {
  test('should derive shaping and live status from stored triage, discovery, spec and roster', async () => {
    // Arrange + Act
    const tasks = [named('F1', {}, { assignee: 'worker' }), named('F3')];
    const before = structuredClone(tasks);
    const report = await reader(tasks, ['worker']).read('F3', ['F1'], 'New goal');
    // Assert
    expect(report.invalidations[0]?.running).toBe(true);
    expect(report.approval).toBe('owner');
    expect(report.at).toBe('2026-12-20T10:00:00.000Z');
    expect(tasks).toEqual(before);
    expect((await reader(tasks).read('F3')).invalidations).toEqual([]);
    expect((await reader(tasks).read('F3', ['F1'])).invalidations[0]?.reason).toBe(
      'This intent replaces the overlapping goal',
    );
  });
  test('should refuse forged work stages before discovery cleared and accept completed discovery', async () => {
    // Arrange + Act
    const record = triage({
      discovery: ['survey'],
      clarity: { answers: { ...triage().clarity.answers, approachKnown: false }, goalUnclear: false },
    });
    const unshaped = named('F3', { triage: record });
    // Assert
    expect((await reader([unshaped]).read('F3')).refused).toEqual([{ task: 'F3', reason: 'unshaped' }]);
    const cleared = named('F3', { triage: record, discovery: { outcome: { outcome: 'clear' }, assumptions: [] } });
    expect((await reader([cleared]).read('F3')).refused).toEqual([]);
  });
  test('should reject missing triage, missing specs and non-live stages, and ignore legacy tasks', () => {
    // Arrange + Act
    const noTriage = named('F1');
    const noSpec = named('F2');
    if (noTriage.work !== undefined) delete noTriage.work.triage;
    if (noSpec.work !== undefined) delete noSpec.work.spec;
    const legacy = named('F5');
    delete legacy.work;
    const mapped = joinTasksOf(
      [
        noTriage,
        noSpec,
        named('F3', { stage: 'spec' }),
        named('F4', {}, { assignee: 'gone' }),
        legacy,
        named('F6', {}, { dropped: { reason: 'no', at: '2026-12-20T10:00:00.000Z' } }),
      ],
      new Set(),
    );
    // Assert
    expect(mapped.map(task => [task.id, task.shaped, task.running])).toEqual([
      ['F1', false, false],
      ['F2', false, false],
      ['F3', false, false],
      ['F4', true, false],
      ['F5', false, false],
      ['F6', false, false],
    ]);
  });
  test('should include unfinished local descendants, traverse done ancestors and terminate parent cycles', async () => {
    // Arrange + Act
    const tasks = [
      named('F3', {}, { parent: { id: 'F4' } }),
      named('F4', {}, { parent: { id: 'F3' } }),
      named('F5', {}, { parent: { id: 'F3', machineId: 'elsewhere' } }),
      named('F6', { stage: 'done' }, { parent: { id: 'F3' } }),
      named('F7', {}, { parent: { id: 'F6' } }),
      named('F8', {}, { parent: { id: 'F3', machineId: tasksMachine() } }),
    ];
    const report = await reader(tasks).read('F3');
    // Assert
    expect(report.refused).toEqual([]);
    expect(report.units.flatMap(unit => unit.tasks)).toEqual(['F5', 'F3', 'F4', 'F7', 'F8']);
    // F5 remains existing graph work (it shares the file), but was not adopted as a member.
    const refusing = named('F5', { stage: 'triage' }, { parent: { id: 'F3', machineId: 'elsewhere' } });
    expect((await reader([named('F3'), refusing]).read('F3')).refused).toEqual([]);
  });
  test('should report a missing root even when only its child is present', async () => {
    // Arrange + Act
    // Assert
    expect((await reader([named('F4', {}, { parent: { id: 'F3' } })]).read('F3')).refused).toEqual([
      { task: 'F3', reason: 'missing' },
    ]);
  });
  test('should explain replacement proposals that cannot affect this graph', async () => {
    // Arrange + Act
    const subject = reader([named('F1', {}, { files: ['other'] }), named('F3')]);
    // Assert
    await expect(subject.read('F3', ['F1'])).rejects.toMatchObject({ code: 'invalid' });
    await expect(subject.read('F3', ['F99'])).rejects.toThrow('must be open work');
    expect((await subject.read('F99', ['F1'])).refused).toEqual([{ task: 'F99', reason: 'missing' }]);
  });
});

const tasksMachine = (): string => named('F1').machineId;
