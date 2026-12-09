import { describe, test } from 'bun:test';
import should from 'should';
import { RUN_ORIGIN } from '../../../daemon/runner/starter.ts';
import { runnerWorld } from '../../support/runner-world.ts';

const queued = async (overrides: Record<string, unknown> = {}) => {
  const world = await runnerWorld({ machine: { startsPerMinute: 100 } as never });
  world.addLoop({ on: { manual: true }, ...overrides });
  await world.repo.enqueue({ loopId: 'L1', project: 'unfiled', triggerKey: 'manual:1', round: 1 });
  return world;
};
const run = (world: Awaited<ReturnType<typeof queued>>) =>
  world.rows<{
    state: string;
    reason_class: string | null;
    usd: number | null;
    ferret: string | null;
    deadline_at: number | null;
  }>('SELECT state, reason_class, usd, ferret, deadline_at FROM runs')[0];

describe('starter', () => {
  test('a start is for an AGENT, fenced, with the run id as its request id and a brief that names the run', async () => {
    const world = await queued({ card: '&F8400' });
    await world.starter.start('L1:r1');
    const [start] = world.lifecycle.starts;
    should(RUN_ORIGIN).eql({ kind: 'agent' });
    should(start?.origin).eql({ kind: 'agent' });
    should(start?.requestId).equal('L1:r1');
    should(start?.request).containEql({ folder: '/work/project', runtime: 'claude-sonnet', by: 'ferret' });
    should(start?.request.options).eql({ mode: 'auto', purpose: 'other', label: 'loop:L1:r1', card: 'F8400' });
    should(start?.request.prompt).containEql('# Loop run L1:r1 — Rounds');
    should(start?.request.prompt).containEql('Review the PR named in the trigger.');
    should(run(world)?.state).equal('running');
  });

  test('without a card the start names none; a second round is told what the first reported', async () => {
    const world = await queued();
    await world.starter.start('L1:r1');
    should(world.lifecycle.starts[0]?.request.options).eql({ mode: 'auto', purpose: 'other', label: 'loop:L1:r1' });
    world.db.exec("UPDATE runs SET state = 'done', outcome = 'changed', report = 'fixed lint'");
    await world.repo.enqueue({ loopId: 'L1', project: 'unfiled', triggerKey: 'manual:1', round: 2 });
    await world.starter.start('L1:r2');
    should(world.lifecycle.starts[1]?.request.prompt).containEql('fixed lint');
    should(world.lifecycle.starts[1]?.request.prompt).containEql('round 2 of at most 5');
  });

  test('the deadline is the run minutes from now, written with the ferret before the start', async () => {
    const world = await queued({ budget: { minutes: 12 } });
    await world.starter.start('L1:r1');
    should(run(world)?.deadline_at).equal(world.clock.nowMs() + 12 * 60_000);
    should(run(world)?.ferret).equal('fy-run1');
  });

  test('a second pass for the same run does not start it twice, and driving a run that is not starting is nothing', async () => {
    const world = await queued();
    should(await world.starter.start('L1:r1')).equal(true);
    should(await world.starter.start('L1:r1')).equal(false);
    await world.starter.drive('L1:r1');
    await world.starter.drive('L9:r9');
    should(world.lifecycle.starts).have.length(1);
    should(await world.starter.recover()).equal(0);
  });

  test('a project with no folder, a loop with no file and a refused reservation fail the run (it never ran: spend is a known zero)', async () => {
    const noFolder = await queued();
    noFolder.state.folder = undefined;
    await noFolder.starter.start('L1:r1');
    should(run(noFolder)).containEql({ state: 'failed', reason_class: 'blocked', usd: 0 });
    should(noFolder.rows<{ text: string }>('SELECT text FROM journal')[0]?.text).containEql('has no folder');

    const noFile = await queued();
    noFile.files.clear();
    await noFile.starter.start('L1:r1');
    should(run(noFile)).containEql({ state: 'failed', reason_class: 'blocked' });

    const refused = await queued();
    refused.lifecycle.reserve = async () => ({ ok: false, error: { code: 'digest-mismatch' } }) as never;
    await refused.starter.start('L1:r1');
    should(run(refused)).containEql({ state: 'failed', reason_class: 'start-failed' });
    should(refused.lifecycle.starts).have.length(0);
  });

  test('a start that cannot be made again (refused, folder, state home…) is start-failed; one the machine could not do now is a dead worker', async () => {
    for (const code of [
      'refused',
      'unservable_model',
      'folder',
      'state_home',
      'state_home_unresolved',
      'harness_not_installed',
    ] as const) {
      const world = await queued();
      world.lifecycle.failure = { code, reason: 'no' };
      await world.starter.start('L1:r1');
      should([code, run(world)?.reason_class]).eql([code, 'start-failed']);
    }
    for (const code of ['harness_unavailable', 'runner_unavailable', 'login_unavailable', 'failed'] as const) {
      const world = await queued();
      world.lifecycle.failure = { code, reason: 'later' };
      await world.starter.start('L1:r1');
      should([code, run(world)?.reason_class]).eql([code, 'dead-worker']);
    }
  });

  test('a run that is no longer starting after its ferret is written is left to whoever changed it', async () => {
    const world = await queued();
    const reserve = world.lifecycle.reserve;
    world.lifecycle.reserve = async (id, digest) => {
      const answer = await reserve(id, digest);
      world.db.exec("UPDATE runs SET state = 'skipped'");
      return answer;
    };
    await world.starter.start('L1:r1');
    should(world.lifecycle.starts).have.length(0);
    should(run(world)?.state).equal('skipped');
  });
});
