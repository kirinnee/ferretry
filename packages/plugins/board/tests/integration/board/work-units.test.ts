/**
 * Work wiring W2 on the real store: the units read asks `board.sqlite` for the tasks at the eligible stages (and the stalled
 * ones, whose resume stage decides) and groups them. Stored files and waits come back through the store, so the rule reads what a
 * real write left, and a task is judged by its stage alone, however the read would otherwise have found it.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type CardPhase, type CardStage, type Task, type TaskId, type WorkBlock } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { WorkUnitsRead } from '../../../daemon/lib/work/units-read.ts';
import { OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const AT = '2026-12-20T10:00:00.000Z';
const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const task = (id: string, stage: CardStage, over: Partial<Task> = {}, work: Partial<WorkBlock> = {}): Task => ({
  ...workTask({ stage, triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over),
  id,
});

const world = async (tasks: readonly Task[]) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const each of tasks) await rig.store.write(each.id as TaskId, async () => ({ task: each, result: null }));
  return { rig, read: async () => await new WorkUnitsRead({ store: rig.store, now: () => AT }).read() };
};

const shape = async (tasks: readonly Task[]) => (await (await world(tasks)).read()).units.map(unit => unit.tasks);

describe('the work units read on board.sqlite', () => {
  it('joins tasks that claim one file and tasks that wait on one another, and leaves the rest apart', async () => {
    const { read } = await world([
      task('F1', 'work', { files: ['packages/a/x.ts'] }),
      task('F2', 'plans', { files: ['packages/a'] }),
      task('F3', 'work', { dependsOn: [{ task: { id: 'F5' }, until: 'shipped' }] }),
      task('F5', 'plans'),
      task('F7', 'work', { files: ['packages/b/y.ts'] }),
    ]);
    const report = await read();
    should(report.at).equal(AT);
    should(report.units.map(unit => [unit.id, unit.tasks])).eql([
      ['unit-F1', ['F1', 'F2']],
      ['unit-F3', ['F5', 'F3']],
      ['unit-F7', ['F7']],
    ]);
    should(report.units[0]?.links).eql([{ kind: 'file', tasks: ['F1', 'F2'], path: 'packages/a/x.ts' }]);
  });

  it('leaves a task that is not shaped yet in no unit, even when it claims the same file', async () => {
    should(await shape([task('F1', 'work', { files: ['a.ts'] }), task('F2', 'spec', { files: ['a.ts'] })])).eql([
      ['F1'],
    ]);
  });

  it('keeps the same file name in two projects apart: units are per project', async () => {
    const { read } = await world([
      task('F1', 'work', { files: ['a.ts'] }),
      task('F2', 'work', { files: ['a.ts'], projectId: OTHER_PROJECT }),
    ]);
    should((await read()).units.map(unit => [unit.id, unit.project])).eql([
      ['unit-F1', PROJECT],
      ['unit-F2', OTHER_PROJECT],
    ]);
  });

  it('judges a stalled task by the stage it resumes to: a stalled spec stays out, as does an old row with no resume stage', async () => {
    const stalled = (id: string, resumeTo?: CardPhase) =>
      task(id, 'stalled', { files: ['a.ts'] }, resumeTo === undefined ? {} : { resumeTo });
    should(
      await shape([
        task('F1', 'work', { files: ['a.ts'] }),
        stalled('F2', 'spec'),
        stalled('F3', 'plans'),
        stalled('F4', 'work'),
        stalled('F5'),
      ]),
    ).eql([['F1', 'F3', 'F4']]);
  });

  it('puts a proven task in its unit however it is found: by its file alone, or because a wait names it', async () => {
    const proven = task('F2', 'proven', { files: ['a.ts'] });
    const rig = await world([task('F1', 'work', { files: ['a.ts'] }), proven]);
    // A wait on a proven task is satisfied (a build-after is freed once built): it groups the two but no longer orders them (W3 first step).
    // The reason this once differed: a proven task is stored in the closed lane, which the open scan leaves out.
    should((await rig.rig.store.read('open')).cards.map(each => each.id)).eql(['F1']);
    should((await rig.read()).units.map(unit => unit.tasks)).eql([['F1', 'F2']]);
    should(
      await shape([
        task('F1', 'work', { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
        task('F2', 'proven'),
      ]),
    ).eql([['F1', 'F2']]);
    should(
      await shape([
        task('F1', 'work', { files: ['a.ts'], dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
        proven,
      ]),
    ).eql([['F1', 'F2']]);
  });

  it('leaves out a dropped or finished task and answers no stages with no tasks', async () => {
    const { rig, read } = await world([
      task('F1', 'work', { files: ['a.ts'] }),
      task('F2', 'work', { files: ['a.ts'], dropped: { reason: 'no', at: AT } as never }),
      task('F3', 'done', { files: ['a.ts'] }),
    ]);
    should((await read()).units.map(unit => unit.tasks)).eql([['F1']]);
    should(await rig.store.workAt([])).eql([]);
    should((await rig.store.workAt(['done'])).map(each => each.id)).eql(['F3']);
  });

  it('has no units on an empty board', async () => {
    should((await (await world([])).read()).units).eql([]);
  });
});

it('refuses the W2 eligible set when a closed proven bridge is quarantined, instead of splitting its unit', async () => {
  // Arrange: the broken bridge is outside the open board but belongs to W2's authoritative eligible set.
  const { rig, read } = await world([
    task('F1', 'proven', { files: ['a.ts', 'b.ts'] }),
    task('F2', 'work', { files: ['a.ts'] }),
    task('F3', 'work', { files: ['b.ts'] }),
  ]);
  await rig.db.mutate({
    request: { caller: 'self', requestId: 'damage-bridge', digest: 'damage-bridge', result: 'null' },
    statements: [{ sql: "UPDATE tasks SET body = '{}' WHERE id = 'F1'" }],
  });

  // Act / Assert
  await should(read()).be.rejectedWith(new BoardUnavailableError('a Work row could not be read whole'), {
    detail: 'a Work row could not be read whole',
  });
});
