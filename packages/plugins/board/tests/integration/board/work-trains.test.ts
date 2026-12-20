/**
 * Work wiring W3 on the real store: the trains read takes ONE snapshot of the open board from `board.sqlite` (a LISTING that carries
 * a spec as a summary, the tasks they name, one task read in full where a spec matters) and hands it to the board's own rules: the
 * merge gate, the keeper's stack reconciliation, the Work eligibility and transition rules. The trains it composes are the order of
 * those verdicts, so what a real write left is what the read answers on.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type PrLink, type Task, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { WorkTrainsRead } from '../../../daemon/lib/work/trains-read.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { FakeLanes, MACHINE, OTHER_PROJECT } from '../../support/board.ts';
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
  checksRevision: 'b'.repeat(40),
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: '2026-12-20T09:00:00.000Z',
  ...over,
});
const links = (branch: string | null, ...prs: PrLink[]): Task['links'] => ({ prs, branch, commits: [], docs: [] });

const task = (
  id: string,
  stage: 'plans' | 'work' | 'built' | 'proven' | 'spec' | 'triage',
  over: Partial<Task> = {},
): Task => ({
  ...workTask(
    { stage, triage: triage(), discovery: { outcome: null, assumptions: [] } },
    { laneId: 'implement', ...over },
  ),
  id,
});
/** Being made, with an open, finished pull request whose checks pass on a head: ready to merge. */
const ready = (id: string, n: number, over: Partial<Task> = {}): Task =>
  task(id, 'work', { links: links(null, pr(n)), ...over });
const withSpec = (base: Task, markdown: string): Task => ({
  ...base,
  work: { ...(base.work as NonNullable<Task['work']>), spec: workSpecOf({ version: 1, markdown }) },
});
const waitOn = (id: string, until = 'shipped'): Task['dependsOn'][number] => ({ task: { id }, until });

const trainsOf = async (tasks: readonly Task[], cap?: number) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const each of tasks) await rig.store.write(each.id as TaskId, async () => ({ task: each, result: null }));
  const ports = { store: rig.store, lanes: new FakeLanes(), machineId: () => MACHINE, now: () => AT };
  return await new WorkTrainsRead(ports, cap).read();
};
const prsOn = (report: Awaited<ReturnType<typeof trainsOf>>) =>
  report.trains.map(train => train.prs.map(each => each.pr));

describe('the work trains read on board.sqlite', () => {
  it('rides ready PRs together, holds what is not ready and leaves what already merged out', async () => {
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
    should(prsOn(report)).eql([['o/r#1', 'o/r#2', 'o/r#5']]);
    should(report.held.map(held => [held.pr, held.why.kind])).eql([['o/r#3', 'building']]);
  });

  it('answers per PR: a wait of a task that ships in a PR, on a task still in spec, holds that PR once', async () => {
    const report = await trainsOf([
      ready('F1', 1, { files: ['a.ts'] }),
      ready('F2', 1, { files: ['b.ts'], dependsOn: [waitOn('F9')] }),
      task('F9', 'spec'),
    ]);
    should(report.trains).eql([]);
    should(report.held.map(held => [held.pr, held.tasks, held.why.kind])).eql([['o/r#1', ['F1', 'F2'], 'waits']]);
  });

  it('puts 13 tasks on one green PR on ONE train', async () => {
    const report = await trainsOf(
      Array.from({ length: 13 }, (_, at) => ready(`F${String(at + 1)}`, 1, { files: [`f${String(at)}.ts`] })),
    );
    should(prsOn(report)).eql([['o/r#1']]);
    should(report.trains[0]?.tasks).have.length(13);
  });

  it('orders by what a merge frees: a build-after the rules build rides after, a release-after holds', async () => {
    const built = await trainsOf([
      ready('F1', 1, { dependsOn: [waitOn('F2', 'build-after')] }),
      withSpec(ready('F2', 2), '# Make spec\n\n## Built check\n\nmerged green\n'),
    ]);
    should(prsOn(built)).eql([['o/r#2', 'o/r#1']]);
    const released = await trainsOf([ready('F1', 1, { dependsOn: [waitOn('F2', 'release-after')] }), ready('F2', 2)]);
    should(prsOn(released)).eql([['o/r#2']]);
    should(released.held.map(held => held.why.kind)).eql(['waits']);
  });

  it('reads a spec in full for the stack, though a listing carries only a summary of it', async () => {
    const upper = withSpec(ready('F1', 1), '# Make spec\n\n## Repos\n\no/r into base\n');
    const lower = ready('F2', 2, { links: links('base', pr(2)) });
    should(prsOn(await trainsOf([upper, lower]))).eql([['o/r#2', 'o/r#1']]);
  });

  it('reads a legacy blocker through its project’s real lane set: active holds the wait, closed frees it', async () => {
    const legacy = (laneId: string): Task => ({ ...workTask({}, { id: 'F2', laneId }), work: undefined }) as Task;
    const waiter = ready('F1', 1, { dependsOn: [waitOn('F2')] });
    should((await trainsOf([waiter, legacy('implement')])).held.map(held => held.why.kind)).eql(['waits']);
    should(prsOn(await trainsOf([waiter, legacy('merged')]))).eql([['o/r#1']]);
  });

  it('holds a work unit over the cap, whole: 13 tasks on one file with a cap of 12', async () => {
    const cards = Array.from({ length: 13 }, (_, at) => ready(`F${String(at + 1)}`, at + 1, { files: ['shared.ts'] }));
    const report = await trainsOf(cards, 12);
    should(report.trains).eql([]);
    should(report.held).have.length(13);
    should(report.held.every(held => held.why.kind === 'oversize')).equal(true);
  });

  it('groups a unit as W2 does: a proven task in the closed lane that nothing references still makes 13 PRs one unit over the cap', async () => {
    const cards = Array.from({ length: 13 }, (_, at) =>
      ready(`F${String(at + 1)}`, at + 1, { files: [`f${String(at)}.ts`] }),
    );
    const bridge = task('F20', 'proven', {
      laneId: 'closed',
      files: Array.from({ length: 13 }, (_, at) => `f${String(at)}.ts`),
    });
    const report = await trainsOf([...cards, bridge], 12);
    should(report.trains).eql([]);
    should(report.held.filter(held => held.why.kind === 'oversize')).have.length(13);
  });

  it('lists the shaped tasks that ship in a PR, and settles the freshest evidence of one PR across tasks', async () => {
    const lead = ready('F1', 1, { files: ['lead.ts'] });
    const helper = task('F2', 'work', { parent: { id: 'F1' }, files: ['helper.ts'] });
    const report = await trainsOf([lead, helper]);
    should(report.trains[0]?.prs[0]?.tasks).eql(['F1', 'F2']);
    const red = task('F3', 'triage', {
      links: links(null, pr(1, { checks: 'failing', polledAt: '2026-12-20T10:00:00.000Z' })),
    });
    const held = await trainsOf([lead, red]);
    should(held.trains).eql([]);
    should(held.held.map(each => each.why.kind)).eql(['building']);
  });

  it('stops at the cap in pull requests', async () => {
    const report = await trainsOf([ready('F1', 1, { files: ['a'] }), ready('F2', 2, { files: ['b'] })], 1);
    should(report.cap).equal(1);
    should(prsOn(report)).eql([['o/r#1'], ['o/r#2']]);
  });

  it('has no trains on an empty board', async () => {
    const report = await trainsOf([]);
    should([report.unreadable, report.trains, report.held]).eql([[], [], []]);
  });
});
