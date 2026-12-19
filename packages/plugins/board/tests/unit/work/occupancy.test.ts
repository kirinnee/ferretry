import { describe, expect, test } from 'bun:test';
import { type Task } from '../../../contract/index.ts';
import { occupancyOf } from '../../../daemon/lib/work/occupancy.ts';
import { OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { named } from '../../support/work-plan-rig.ts';

const role = (task: string, ferret: string, project: string = PROJECT) => ({ task, ferret, project });
const live = (...ids: string[]) => new Set(ids);
const shape = (rows: ReturnType<typeof occupancyOf>) =>
  rows.map(row => `${row.task}:${row.ferret}:${row.project}:${row.round}`);

describe('the one occupancy list', () => {
  test('every live ferret that works a task is one row: the assignee, and each round ferret', () => {
    const tasks = [named('F1', {}, { assignee: 'a' }), named('F2')];
    expect(shape(occupancyOf(tasks, [role('F2', 'r1'), role('F2', 'r2')], live('a', 'r1', 'r2')))).toEqual([
      `F2:r1:${PROJECT}:true`,
      `F2:r2:${PROJECT}:true`,
      `F1:a:${PROJECT}:false`,
    ]);
  });

  test('a ferret that has stopped holds nothing, as an assignee or a round ferret', () => {
    const tasks = [named('F1', {}, { assignee: 'gone' })];
    expect(occupancyOf(tasks, [role('F1', 'also-gone')], live())).toEqual([]);
  });

  test('a row repeated by two sources is one row, and a ferret both assignee and round ferret of a task is the round ferret', () => {
    const tasks = [named('F1', {}, { assignee: 'r1' })];
    expect(shape(occupancyOf(tasks, [role('F1', 'r1'), role('F1', 'r1')], live('r1')))).toEqual([
      `F1:r1:${PROJECT}:true`,
    ]);
  });

  test('a round ferret of a task the board does not list is still a row, in the project the row names', () => {
    expect(shape(occupancyOf([], [role('F9', 'r1', OTHER_PROJECT)], live('r1')))).toEqual([
      `F9:r1:${OTHER_PROJECT}:true`,
    ]);
  });

  test('one ferret on two tasks is a row for each: the scheduler counts it once per scope', () => {
    const tasks = [named('F1', {}, { assignee: 'a' }), named('F2', {}, { assignee: 'a', projectId: OTHER_PROJECT })];
    expect(shape(occupancyOf(tasks, [], live('a')))).toEqual([`F1:a:${PROJECT}:false`, `F2:a:${OTHER_PROJECT}:false`]);
  });

  test('a task without a Work block holds nothing', () => {
    const legacy = { ...named('F1', {}, { assignee: 'a' }), work: undefined } as Task;
    expect(occupancyOf([legacy], [], live('a'))).toEqual([]);
  });
});
