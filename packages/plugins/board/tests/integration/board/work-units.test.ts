/**
 * Work wiring W2 on the real store: the units read takes the open board from `board.sqlite` (the tasks and the ones they name) and
 * groups them. Stored files and waits come back through the store, so the rule reads what a real write left.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId } from '../../../contract/index.ts';
import { openWorking } from '../../../daemon/lib/board/working-index.ts';
import { WorkUnitsRead } from '../../../daemon/lib/work/units-read.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const AT = '2026-12-20T10:00:00.000Z';
const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const task = (id: string, stage: 'plans' | 'work' | 'spec' | 'done', over: Partial<Task> = {}): Task => ({
  ...workTask({ stage, triage: triage(), discovery: { outcome: null, assumptions: [] } }, over),
  id,
});

const unitsOf = async (tasks: readonly Task[]) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const each of tasks) await rig.store.write(each.id as TaskId, async () => ({ task: each, result: null }));
  return await new WorkUnitsRead({ tasks: async () => (await openWorking(rig.store)).cards, now: () => AT }).read();
};

describe('the work units read on board.sqlite', () => {
  it('joins tasks that claim one file and tasks that wait on one another, and leaves the rest apart', async () => {
    const report = await unitsOf([
      task('F1', 'work', { files: ['packages/a/x.ts'] }),
      task('F2', 'plans', { files: ['packages/a'] }),
      task('F3', 'work', { dependsOn: [{ task: { id: 'F5' }, until: 'shipped' }] }),
      task('F5', 'plans'),
      task('F7', 'work', { files: ['packages/b/y.ts'] }),
    ]);
    should(report.at).equal(AT);
    should(report.units.map(unit => [unit.id, unit.tasks])).eql([
      ['unit-F1', ['F1', 'F2']],
      ['unit-F3', ['F5', 'F3']],
      ['unit-F7', ['F7']],
    ]);
    should(report.units[0]?.links).eql([{ kind: 'file', tasks: ['F1', 'F2'], path: 'packages/a/x.ts' }]);
  });

  it('keeps the same file name in two projects apart: units are per project', async () => {
    const report = await unitsOf([
      task('F1', 'work', { files: ['a.ts'] }),
      task('F2', 'work', { files: ['a.ts'], projectId: OTHER_PROJECT }),
    ]);
    should(report.units.map(unit => [unit.id, unit.project])).eql([
      ['unit-F1', PROJECT],
      ['unit-F2', OTHER_PROJECT],
    ]);
  });

  it('leaves a task that is not shaped yet in no unit, even when it claims the same file', async () => {
    const report = await unitsOf([task('F1', 'work', { files: ['a.ts'] }), task('F2', 'spec', { files: ['a.ts'] })]);
    should(report.units.map(unit => unit.tasks)).eql([['F1']]);
  });

  it('has no units on an empty board', async () => {
    should((await unitsOf([])).units).eql([]);
  });
});
