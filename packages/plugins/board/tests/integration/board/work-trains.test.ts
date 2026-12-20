/**
 * Work wiring W3 on the real store: the trains read takes ONE snapshot of the open board from `board.sqlite` (the tasks and the ones
 * they name), asks the merge gate, the shipping units, E23's stack resolution and the dependency status what merges together and in
 * which order, and composes the trains. Stored files, stages, pull requests and waits come back through the store, so the rules read
 * what a real write left.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type PrLink, type Task, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { WorkTrainsRead } from '../../../daemon/lib/work/trains-read.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { MACHINE, OTHER_PROJECT, oldQuickLanes } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const AT = '2026-12-20T10:00:00.000Z';
const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const pr = (number: number, over: Partial<PrLink> = {}): PrLink => ({
  url: `https://github.com/o/r/pull/${String(number)}`,
  number,
  repo: 'o/r',
  state: 'open',
  draft: false,
  checks: 'passing',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: '2026-12-20T09:00:00.000Z',
  ...over,
});
const links = (branch: string | null, ...prs: PrLink[]): Task['links'] => ({ prs, branch, commits: [], docs: [] });

const task = (id: string, stage: 'plans' | 'work' | 'built' | 'spec', over: Partial<Task> = {}): Task => ({
  ...workTask({ stage, triage: triage(), discovery: { outcome: null, assumptions: [] } }, over),
  id,
});
/** Being made, with an open, finished, green pull request: ready to merge. */
const ready = (id: string, n: number, over: Partial<Task> = {}): Task =>
  task(id, 'work', { links: links(null, pr(n)), ...over });
const waitOn = (id: string, until = 'shipped'): Task['dependsOn'][number] => ({ task: { id }, until });

const trainsOf = async (tasks: readonly Task[], cap?: number) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const each of tasks) await rig.store.write(each.id as TaskId, async () => ({ task: each, result: null }));
  const ports = {
    store: rig.store,
    lanes: { laneSet: async () => oldQuickLanes() },
    machineId: () => MACHINE,
    now: () => AT,
  };
  return await new WorkTrainsRead(ports, cap).read();
};
const tasksOn = (report: Awaited<ReturnType<typeof trainsOf>>) => report.trains.map(train => train.tasks);

describe('the work trains read on board.sqlite', () => {
  it('rides ready groups together, holds what is not ready and leaves what already merged out', async () => {
    const report = await trainsOf([
      ready('F1', 1, { files: ['packages/a/x.ts'] }),
      ready('F2', 2, { files: ['packages/b/y.ts'] }),
      task('F3', 'work', { files: ['packages/c/z.ts'], links: links(null, pr(3, { draft: true })) }),
      task('F4', 'built', {
        files: ['packages/d/w.ts'],
        links: links(null, pr(4, { state: 'merged', mergedAt: AT, mergeSha: 'a'.repeat(40) })),
      }),
      ready('F5', 5, { files: ['packages/c/z.ts'], projectId: OTHER_PROJECT }),
    ]);
    should(report.at).equal(AT);
    should(tasksOn(report)).eql([['F1', 'F2', 'F5']]);
    should(report.held.map(held => [held.group, held.why.kind])).eql([['merge-F3', 'building']]);
  });

  it('keeps cards that share a PR in one group: a wait of one on a card still in spec holds the PR, once', async () => {
    const report = await trainsOf([
      ready('F1', 1, { files: ['a.ts'] }),
      ready('F2', 1, { files: ['b.ts'], dependsOn: [waitOn('F9')] }),
      task('F9', 'spec'),
    ]);
    should(report.trains).eql([]);
    should(report.held.map(held => [held.group, held.tasks, held.why])).eql([
      ['merge-F1', ['F1', 'F2'], { kind: 'open-wait', task: 'F2', on: 'F9' }],
    ]);
  });

  it('puts 13 cards on one green PR on ONE train', async () => {
    const report = await trainsOf(
      Array.from({ length: 13 }, (_, at) => ready(`F${String(at + 1)}`, 1, { files: [`f${String(at)}.ts`] })),
    );
    should(report.trains.map(train => train.prs)).eql([['https://github.com/o/r/pull/1']]);
    should(report.trains[0]?.tasks).have.length(13);
  });

  it('orders by the gate’s waits: a build-after puts the prerequisite first; a release-after holds the waiter', async () => {
    const shipped = await trainsOf([ready('F1', 1, { dependsOn: [waitOn('F2')] }), ready('F2', 2)]);
    should(tasksOn(shipped)).eql([['F2'], ['F1']]);
    const released = await trainsOf([ready('F1', 1, { dependsOn: [waitOn('F2', 'released')] }), ready('F2', 2)]);
    should(tasksOn(released)).eql([['F2']]);
    should(released.held.map(held => held.why)).eql([{ kind: 'open-wait', task: 'F1', on: 'F2' }]);
  });

  it('puts the base of a stack first, before and after the keeper writes its row', async () => {
    const upper = (over: Partial<Task> = {}): Task => {
      const base = ready('F1', 1, over);
      return {
        ...base,
        work: {
          ...(base.work as NonNullable<Task['work']>),
          kind: 'make',
          spec: workSpecOf({ version: 1, markdown: '# Make spec\n\n## Repos\n\no/r into base\n' }),
        },
      };
    };
    const lower = ready('F2', 2, { links: links('base', pr(2)) });
    should(tasksOn(await trainsOf([upper(), lower]))).eql([['F2', 'F1']]);
    const row = {
      task: { id: 'F2' },
      until: 'stack-after',
      freedBy: 'merged',
      note: 'stack: the spec names the branch of the task below',
    };
    should(tasksOn(await trainsOf([upper({ dependsOn: [row as never] }), lower]))).eql([['F2', 'F1']]);
  });

  it('reads a legacy blocker through its project’s real lane set: active holds the wait, closed frees it', async () => {
    const legacy = (laneId: string): Task => workTask({}, { id: 'F2', laneId, work: undefined });
    const waiter = ready('F1', 1, { dependsOn: [waitOn('F2')] });
    should((await trainsOf([waiter, legacy('doing')])).held.map(held => held.why)).eql([
      { kind: 'open-wait', task: 'F1', on: 'F2' },
    ]);
    should(tasksOn(await trainsOf([waiter, legacy('closed')]))).eql([['F1']]);
  });

  it('holds a work unit over the cap, whole: 13 cards on one file with cap 12', async () => {
    const cards = Array.from({ length: 13 }, (_, at) => ready(`F${String(at + 1)}`, at + 1, { files: ['shared.ts'] }));
    const report = await trainsOf(cards, 12);
    should(report.trains).eql([]);
    should(report.held).have.length(13);
    should(report.held.every(held => held.why.kind === 'oversize')).equal(true);
  });

  it('stops at the cap in pull requests', async () => {
    const report = await trainsOf([ready('F1', 1, { files: ['a'] }), ready('F2', 2, { files: ['b'] })], 1);
    should(report.cap).equal(1);
    should(tasksOn(report)).eql([['F1'], ['F2']]);
  });

  it('has no trains on an empty board', async () => {
    const report = await trainsOf([]);
    should([report.trains, report.held]).eql([[], []]);
  });
});
