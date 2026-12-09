import { describe, test } from 'bun:test';
import should from 'should';
import { FORCE_AFTER_MS } from '../../../daemon/runner/deadlines.ts';
import { runnerWorld } from '../../support/runner-world.ts';

const MINUTE = 60_000;

const running = async (project: Record<string, unknown> = {}) => {
  const world = await runnerWorld({ machine: { startsPerMinute: 100 } as never, project: project as never });
  world.addLoop({ on: { manual: true }, budget: { minutes: 10 } });
  await world.repo.enqueue({ loopId: 'L1', project: 'unfiled', triggerKey: 'manual:1', round: 1 });
  await world.runner.tick();
  const run = world.runs()[0];
  return { world, ferret: run?.ferret ?? '' };
};

describe('deadlines (§5 step 6)', () => {
  test('the deadline is written before the start: now + the run minutes', async () => {
    const { world } = await running();
    const [row] = world.rows<{ deadline_at: number; started_at: number }>('SELECT deadline_at, started_at FROM runs');
    should(row?.deadline_at).equal((row?.started_at ?? 0) + 10 * MINUTE);
  });

  test('past it the ferret is stopped politely, 60 s later for good, and the run ends no-report (timeout), once', async () => {
    const { world, ferret } = await running();
    world.costs.set(ferret, 0.8);
    await world.clock.advance(10 * MINUTE + 1);
    await world.runner.tick();
    await world.runner.tick();
    should(world.lifecycle.stops).eql([{ ferret, how: 'polite' }]);
    should(world.runs()[0]?.state).equal('running');
    await world.clock.advance(FORCE_AFTER_MS);
    await world.flush();
    should(world.lifecycle.stops.map(stop => stop.how)).eql(['polite', 'now']);
    const [run] = world.runs();
    should([run?.state, run?.outcome, run?.reason_class]).eql(['stopped', 'no-report', 'timeout']);
    should(world.rows<{ usd: number }>('SELECT usd FROM runs')[0]?.usd).equal(0.8);
  });

  test('a report that lands in the 60 seconds still counts: the force closes nothing', async () => {
    const { world } = await running();
    await world.clock.advance(10 * MINUTE + 1);
    await world.runner.tick();
    world.db.exec("UPDATE runs SET state = 'done', outcome = 'changed', report = 'fixed'");
    await world.clock.advance(FORCE_AFTER_MS);
    await world.flush();
    should(world.runs()[0]?.state).equal('done');
    should(world.runs()[0]?.outcome).equal('changed');
  });

  test('after a restart the run is still running past its deadline, so the rules stop it again (re-armed from the rows)', async () => {
    const { world, ferret } = await running();
    // The old runner's own timer stops it once; a restart forgets that, so the new runner asks again: harmless, and never missed.
    await world.clock.advance(11 * MINUTE);
    await world.flush();
    should(world.lifecycle.stops).eql([{ ferret, how: 'polite' }]);
    await world.restart().runner.boot();
    should(world.lifecycle.stops).eql([
      { ferret, how: 'polite' },
      { ferret, how: 'polite' },
    ]);
  });

  test('a failure forcing the stop is told, never thrown, and the run is tried again by the next pass', async () => {
    const { world } = await running();
    world.lifecycle.stop = async (ferret, how) => {
      if (how === 'now') throw new Error('the runner is gone');
      world.lifecycle.stops.push({ ferret, how });
    };
    await world.clock.advance(10 * MINUTE + 1);
    await world.flush();
    await world.clock.advance(FORCE_AFTER_MS);
    await world.flush();
    should(world.warnings.some(warning => warning.includes('stopping a run at its deadline failed'))).equal(true);
    should(world.runs()[0]?.state).equal('running');
  });

  test('a ferret that ended within two minutes of its start is a dead worker; later it is only no-report', async () => {
    const early = await running();
    early.world.ended.add(early.ferret);
    await early.world.runner.tick();
    should(early.world.runs().map(run => [run.state, run.reason_class, run.outcome])[0]).eql([
      'failed',
      'dead-worker',
      null,
    ]);
    const late = await running();
    await late.world.clock.advance(5 * MINUTE);
    late.world.ended.add(late.ferret);
    await late.world.runner.tick();
    should(late.world.runs().map(run => [run.state, run.reason_class, run.outcome])[0]).eql([
      'failed',
      'no-report',
      'no-report',
    ]);
  });

  test('Usage down at the end of a run: spend stays null (never zero), and the machine says so once; it says when Usage is back', async () => {
    const { world, ferret } = await running({ perLoop: { usdPerDay: 100, runsPerDay: 8, maxRuns: 5, concurrent: 1 } });
    await world.clock.advance(3 * MINUTE);
    world.state.costFails = true;
    world.ended.add(ferret);
    await world.runner.tick();
    should(world.rows<{ usd: number | null }>('SELECT usd FROM runs')[0]?.usd).equal(null);
    should(world.usage.up).equal(false);
    await world.runner.tick();
    await world.runner.tick();
    const notes = () =>
      world
        .rows<{ reason_key: string }>('SELECT reason_key FROM journal WHERE loop_id IS NULL')
        .map(row => row.reason_key);
    should(notes()).eql(['usage-down']);
    world.state.costFails = false;
    await world.repo.enqueue({ loopId: 'L1', project: 'unfiled', triggerKey: 'manual:2', round: 1 });
    await world.runner.tick();
    const second = world.runs()[1]?.ferret ?? '';
    await world.clock.advance(3 * MINUTE);
    world.ended.add(second);
    await world.runner.tick();
    await world.runner.tick();
    should(notes()).eql(['usage-down', 'usage-up']);
  });

  test('a price that Usage does not know yet is unknown, not an error', async () => {
    const { world, ferret } = await running();
    world.ended.add(ferret);
    await world.runner.tick();
    should(world.rows<{ usd: number | null }>('SELECT usd FROM runs')[0]?.usd).equal(null);
    should(world.usage.up).equal(true);
  });

  test('a run that has no ferret yet, or has already ended, is not touched', async () => {
    const { world } = await running();
    const deadlines = (
      world.runner as unknown as {
        deps: { deadlines: { expire(id: string): Promise<void>; ended(id: string, dead: boolean): Promise<void> } };
      }
    ).deps.deadlines;
    await deadlines.expire('L9:r9');
    await deadlines.ended('L9:r9', true);
    world.db.exec("UPDATE runs SET state = 'done'");
    await deadlines.expire('L1:r1');
    await deadlines.ended('L1:r1', false);
    world.db.exec("UPDATE runs SET state = 'running', ferret = NULL");
    await deadlines.expire('L1:r1');
    should(world.lifecycle.stops).eql([]);
  });
});
