import { describe, expect, test } from 'bun:test';
import type { PrLink, Task } from '../../../contract/index.ts';
import { type WorkTrainsReport, WorkTrainsReportSchema } from '../../../contract/work-trains.ts';
import { isReadyToMerge, trainUnitsOf, WorkTrainsRead } from '../../../daemon/lib/work/trains-read.ts';
import { deriveUnits, unitTasksOf } from '../../../daemon/lib/work/units.ts';
import { MACHINE, PROJECT, boardTask } from '../../support/board.ts';

const pr = (over: Partial<PrLink> = {}): PrLink => ({
  url: 'https://github.com/o/r/pull/1',
  number: 1,
  repo: 'o/r',
  state: 'open',
  draft: false,
  checks: 'passing',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: null,
  ...over,
});
const links = (...prs: PrLink[]): Task['links'] => ({ prs, branch: null, commits: [], docs: [] });
const work = (stage: string): Task['work'] => ({ stage }) as unknown as Task['work'];
const task = (id: string, stage: string, over: Partial<Task> = {}): Task =>
  boardTask({ id, work: work(stage), ...over });
/** A task being made whose pull request is open, not a draft, with passing checks. */
const ready = (id: string, over: Partial<Task> = {}): Task => task(id, 'work', { links: links(pr()), ...over });
const waitOn = (id: string, until = 'shipped', over: object = {}): Task['dependsOn'][number] => ({
  task: { id },
  until,
  ...over,
});
const unitsOf = (tasks: readonly Task[]) => trainUnitsOf(deriveUnits(unitTasksOf(tasks)), tasks, MACHINE);

describe('isReadyToMerge', () => {
  test('a task being made with an open, finished, green pull request is ready', () => {
    expect(isReadyToMerge(ready('F1'))).toBe(true);
    expect(isReadyToMerge(ready('F1', { links: links(pr(), pr({ state: 'merged' })) }))).toBe(true);
  });

  test('no open pull request, a draft, checks that are not passing, or another stage is not ready', () => {
    expect(isReadyToMerge(task('F1', 'work'))).toBe(false);
    expect(isReadyToMerge(task('F1', 'work', { links: links(pr({ state: 'closed' })) }))).toBe(false);
    expect(isReadyToMerge(task('F1', 'work', { links: links(pr({ draft: true })) }))).toBe(false);
    for (const checks of ['none', 'pending', 'failing'] as const)
      expect(isReadyToMerge(task('F1', 'work', { links: links(pr({ checks })) }))).toBe(false);
    expect(isReadyToMerge(task('F1', 'work', { links: links(pr(), pr({ checks: 'pending' })) }))).toBe(false);
    expect(isReadyToMerge(task('F1', 'plans', { links: links(pr()) }))).toBe(false);
    expect(isReadyToMerge(boardTask({ id: 'F1', links: links(pr()) }))).toBe(false);
  });
});

describe('trainUnitsOf', () => {
  test('reads which tasks of a unit are not ready to merge', () => {
    const [only] = unitsOf([ready('F1', { files: ['a'] }), task('F2', 'work', { files: ['a'] })]);
    expect(only?.tasks).toEqual(['F1', 'F2']);
    expect(only?.building).toEqual(['F2']);
    expect(only?.waits).toEqual([]);
  });

  test('a task already built or proven has merged: it is no task of the train, and a unit of such tasks is left out', () => {
    const [only, ...rest] = unitsOf([
      ready('F1', { files: ['a'] }),
      task('F2', 'built', { files: ['a'] }),
      task('F3', 'proven', { files: ['a'] }),
      task('F4', 'built', { files: ['b'] }),
    ]);
    expect(only?.tasks).toEqual(['F1']);
    expect(only?.files).toEqual(['a']);
    expect(rest).toEqual([]);
  });

  test('a task with no work block is in no unit', () => {
    expect(unitsOf([boardTask({ id: 'F1' })])).toEqual([]);
  });

  test('a wait on a task of no unit that has not finished is an open wait; a freed or overridden one is none', () => {
    const open = ready('F1', { dependsOn: [waitOn('F9')] });
    const freed = ready('F2', { dependsOn: [waitOn('F9', 'shipped', { freedAt: '2026-12-20T10:00:00.000Z' })] });
    const [first, second] = unitsOf([open, freed, task('F9', 'spec')]);
    expect(first?.openWaits).toEqual([{ task: 'F1', on: 'F9' }]);
    expect(second?.openWaits).toEqual([]);
  });

  test('a wait on a task nobody can read, or another machine, is open or no wait', () => {
    const missing = ready('F1', { dependsOn: [waitOn('F404')] });
    const abroad = ready('F2', { dependsOn: [{ task: { id: 'F5', machineId: 'machine-2' }, until: 'shipped' }] });
    const [first, second] = unitsOf([missing, abroad]);
    expect(first?.openWaits).toEqual([{ task: 'F1', on: 'F404' }]);
    expect(second?.openWaits).toEqual([]);
  });

  test('a wait inside one unit is no wait of the unit', () => {
    const [only] = unitsOf([ready('F1', { files: ['a'] }), ready('F2', { files: ['a'], dependsOn: [waitOn('F1')] })]);
    expect(only?.waits).toEqual([]);
    expect(only?.openWaits).toEqual([]);
  });
});

describe('trainUnitsOf across units', () => {
  const unitOf = (id: string, ...tasks: string[]) =>
    ({ id: `unit-${id}`, project: PROJECT, tasks, files: [], links: [], cycle: [] }) as never;
  const wires = (waitsOn: Task['dependsOn']) => {
    const tasks = [ready('F1', { dependsOn: waitsOn }), ready('F2')];
    return trainUnitsOf([unitOf('F1', 'F1'), unitOf('F2', 'F2')], tasks, MACHINE)[0]?.waits;
  };

  test('a wait on a task of another unit is a wait on that unit', () => {
    expect(wires([waitOn('F2', 'release-after')])).toEqual([{ on: 'unit-F2', stack: false }]);
  });

  test('a stack-after wait is a stack, unless another kind of wait stands on the same unit', () => {
    expect(wires([waitOn('F2', 'stack-after')])).toEqual([{ on: 'unit-F2', stack: true }]);
    expect(wires([waitOn('F2', 'stack-after'), waitOn('F2', 'release-after')])).toEqual([
      { on: 'unit-F2', stack: false },
    ]);
  });
});

describe('WorkTrainsRead', () => {
  /** A store holding these tasks: `workAt` answers the stages asked for, `many` the ids. */
  const ports = (tasks: readonly Task[]) => ({
    store: {
      workAt: async (stages: readonly string[]) => tasks.filter(each => stages.includes(each.work?.stage ?? '')),
      many: async (ids: readonly string[]) => tasks.filter(each => ids.includes(each.id)),
    } as never,
    machineId: () => MACHINE,
    now: () => '2026-12-20T10:00:00.000Z',
  });

  test('reads ready units onto trains and the rest as held, and the answer parses as the wire shape', async () => {
    const report: WorkTrainsReport = await new WorkTrainsRead(
      ports([ready('F1', { files: ['a'] }), ready('F2', { files: ['b'] }), task('F3', 'work', { files: ['c'] })]),
      5,
    ).read();
    expect(WorkTrainsReportSchema.parse(report)).toEqual(report);
    expect(report.cap).toBe(5);
    expect(report.at).toBe('2026-12-20T10:00:00.000Z');
    expect(report.trains.map(train => train.tasks)).toEqual([['F1', 'F2']]);
    expect(report.held.map(held => held.why.kind)).toEqual(['building']);
  });

  test('reads the tasks a wait names outside the eligible stages: a finished one frees the wait, an unshaped one holds the unit', async () => {
    const report = await new WorkTrainsRead(
      ports([
        ready('F1', { files: ['a'], dependsOn: [waitOn('F8')] }),
        ready('F2', { files: ['b'], dependsOn: [waitOn('F9')] }),
        task('F8', 'done'),
        task('F9', 'spec'),
      ]),
    ).read();
    expect(report.trains.map(train => train.tasks)).toEqual([['F1']]);
    expect(report.held.map(held => held.why)).toEqual([{ kind: 'open-wait', task: 'F2', on: 'F9' }]);
  });

  test('uses the default cap, and answers an empty board with nothing', async () => {
    const report = await new WorkTrainsRead(ports([])).read();
    expect(report).toEqual({ at: '2026-12-20T10:00:00.000Z', cap: 12, trains: [], held: [] });
  });
});
