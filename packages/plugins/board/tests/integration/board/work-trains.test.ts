/**
 * Work wiring W3 on the real store: the trains read takes the tasks from `board.sqlite` by stage (and the ones a wait names), groups
 * them into units and composes the trains. Stored files, stages, pull requests and waits come back through the store, so the rule
 * reads what a real write left.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { PrLink, Task, TaskId } from '../../../contract/index.ts';
import { WorkTrainsRead } from '../../../daemon/lib/work/trains-read.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { MACHINE, OTHER_PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const AT = '2026-12-20T10:00:00.000Z';
const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const pr: PrLink = {
  url: 'https://github.com/o/r/pull/1',
  number: 1,
  repo: 'o/r',
  state: 'open',
  draft: false,
  checks: 'passing',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: '2026-12-20T09:00:00.000Z',
};

const task = (id: string, stage: 'plans' | 'work' | 'built' | 'spec', over: Partial<Task> = {}): Task => ({
  ...workTask({ stage, triage: triage(), discovery: { outcome: null, assumptions: [] } }, over),
  id,
});
/** Being made, with an open, finished, green pull request: ready to merge. */
const ready = (id: string, over: Partial<Task> = {}): Task =>
  task(id, 'work', { links: { prs: [pr], branch: null, commits: [], docs: [] }, ...over });

const trainsOf = async (tasks: readonly Task[], cap?: number) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const each of tasks) await rig.store.write(each.id as TaskId, async () => ({ task: each, result: null }));
  return await new WorkTrainsRead({ store: rig.store, machineId: () => MACHINE, now: () => AT }, cap).read();
};

describe('the work trains read on board.sqlite', () => {
  it('rides ready units together, holds what is not ready and leaves what already merged out', async () => {
    const report = await trainsOf([
      ready('F1', { files: ['packages/a/x.ts'] }),
      ready('F2', { files: ['packages/b/y.ts'] }),
      task('F3', 'work', { files: ['packages/c/z.ts'] }),
      task('F4', 'built', { files: ['packages/d/w.ts'] }),
      ready('F5', { files: ['packages/c/z.ts'], projectId: OTHER_PROJECT }),
    ]);
    should(report.at).equal(AT);
    should(report.trains.map(train => [train.id, train.tasks])).eql([['train-1', ['F1', 'F2', 'F5']]]);
    should(report.held.map(held => [held.unit, held.why.kind])).eql([['unit-F3', 'building']]);
  });

  it('lets units of two projects that claim one path ride together: a repository is one project’s', async () => {
    const report = await trainsOf([
      ready('F1', { files: ['packages/a'] }),
      ready('F2', { files: ['packages/a/x.ts'], projectId: OTHER_PROJECT }),
    ]);
    should(report.trains.map(train => train.tasks)).eql([['F1', 'F2']]);
  });

  it('puts a unit that waits on another project’s unit on a later train, and says why', async () => {
    const report = await trainsOf([
      ready('F1', { dependsOn: [{ task: { id: 'F2' }, until: 'released' }] }),
      ready('F2', { projectId: OTHER_PROJECT }),
    ]);
    should(report.trains.map(train => train.units.map(each => each.unit))).eql([['unit-F2'], ['unit-F1']]);
    should(report.trains[1]?.units[0]?.passed).eql([{ train: 1, because: { kind: 'waits', on: 'unit-F2' } }]);
  });

  it('holds a unit that waits on a task nobody has shaped, and frees one that waits on a finished task', async () => {
    const report = await trainsOf([
      ready('F1', { files: ['a'], dependsOn: [{ task: { id: 'F5' }, until: 'shipped' }] }),
      ready('F2', { files: ['b'], dependsOn: [{ task: { id: 'F6' }, until: 'shipped' }] }),
      task('F5', 'spec'),
      task('F6', 'built'),
    ]);
    should(report.trains.map(train => train.tasks)).eql([['F2']]);
    should(report.held.map(held => held.why)).eql([{ kind: 'open-wait', task: 'F1', on: 'F5' }]);
  });

  it('stops at the cap', async () => {
    const report = await trainsOf([ready('F1', { files: ['a'] }), ready('F2', { files: ['b'] })], 1);
    should(report.cap).equal(1);
    should(report.trains.map(train => train.tasks)).eql([['F1'], ['F2']]);
  });

  it('has no trains on an empty board', async () => {
    const report = await trainsOf([]);
    should([report.trains, report.held]).eql([[], []]);
  });
});
