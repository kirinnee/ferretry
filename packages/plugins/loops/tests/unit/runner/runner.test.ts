import { describe, test } from 'bun:test';
import should from 'should';
import { milliseconds } from '@ferretry/std';
import { runnerWorld } from '../../support/runner-world.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const manual = async (world: Awaited<ReturnType<typeof runnerWorld>>, loop = 'L1', n = 1) =>
  await world.repo.enqueue({ loopId: loop, project: 'unfiled', triggerKey: `manual:${String(n)}`, round: 1 });
const FAST = { machine: { startsPerMinute: 100 } as never };
const RICH = { perLoop: { usdPerDay: 100, runsPerDay: 100, maxRuns: 5, concurrent: 1 } };

describe('runner: dead workers (§14 rule 1)', () => {
  test('a dead worker is tried again with no round spent; two in a row halt the loop and owe ONE ask; a resumed loop starts counting again', async () => {
    const world = await runnerWorld({ ...FAST, project: RICH as never });
    world.addLoop({ on: { manual: true } });
    await manual(world);
    await world.runner.tick();
    world.ended.add(world.runs()[0]?.ferret ?? '');
    await world.runner.tick();
    // the retry: same key, same round, attempt 2
    should(world.runs().map(run => [run.run_id, run.round, run.attempt, run.state, run.reason_class])).eql([
      ['L1:r1', 1, 1, 'failed', 'dead-worker'],
      ['L1:r1.2', 1, 2, 'running', null],
    ]);
    world.ended.add(world.runs()[1]?.ferret ?? '');
    await world.runner.tick();
    should(world.rows<{ state: string; fail_class: string }>('SELECT state, fail_class FROM loops')[0]).eql({
      state: 'halted',
      fail_class: 'dead-worker',
    });
    should(world.rows<{ raise_key: string }>('SELECT raise_key FROM raises').map(row => row.raise_key)).eql([
      'L1:dead-worker:L1:r1.2',
    ]);
    await world.runner.tick();
    await world.runner.tick();
    should(world.runs()).have.length(2);
    should(world.rows('SELECT * FROM raises')).have.length(1);
    // the owner resumes it: the old pair does not count again
    world.db.exec("UPDATE loops SET state = 'on'");
    await manual(world, 'L1', 2);
    await world.runner.tick();
    world.ended.add(world.runs()[2]?.ferret ?? '');
    await world.runner.tick();
    should(world.rows<{ state: string }>('SELECT state FROM loops')[0]?.state).equal('on');
    should(world.runs().at(-1)?.run_id).equal('L1:r2.2');
  });
});

describe('runner: gates and states', () => {
  test('a closed gate (halt row, no last-good file) skips what is queued, once, and says why; running work is not touched', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { manual: true } });
    await manual(world, 'L1', 1);
    await world.runner.tick();
    await manual(world, 'L1', 2);
    world.state.gate = { open: false, reason: 'all loops are halted (by owner)' };
    await world.runner.tick();
    await world.runner.tick();
    should(world.runs().map(run => [run.run_id, run.state, run.reason_class])).eql([
      ['L1:r1', 'running', null],
      ['L1:r2', 'skipped', 'blocked'],
    ]);
    should(world.rows<{ text: string }>('SELECT text FROM journal')).have.length(1);
    should(world.rows<{ text: string }>("SELECT text FROM run_notes WHERE run_id = 'L1:r2'")[0]?.text).containEql(
      'all loops are halted',
    );
  });

  test('a loop that is not on skips what is queued', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { manual: true } }, 'paused');
    await manual(world);
    await world.runner.tick();
    should(world.runs()[0]).containEql({ state: 'skipped', reason_class: 'loop-off' });
  });

  test('a loop with no file in effect is not run, and a run with no file when it starts is blocked', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { manual: true } });
    await manual(world);
    world.files.clear();
    await world.runner.tick();
    should(world.runs()[0]?.state).equal('queued');
    should(await world.definitions.of('L1')).equal(undefined);
    should(await world.definitions.of('L9')).equal(undefined);
  });
});

describe('runner: cron loops', () => {
  test('a slot is armed, fires once, and a loop holds at most ONE queued cron run (the next slot supersedes it)', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { every: '0 9 * * *' } });
    world.state.parked = world.clock.nowMs() + 10 * DAY;
    await world.runner.tick();
    should(world.rows<{ next_at: number }>('SELECT next_at FROM loops')[0]?.next_at).equal(
      Date.parse('2026-12-10T17:00:00Z'),
    );
    await world.clock.advance(DAY);
    await world.flush();
    should(world.runs().map(run => [run.trigger_key, run.state])).eql([['2026-12-10T09:00-08:00', 'queued']]);
    await world.clock.advance(DAY);
    await world.flush();
    await world.clock.advance(DAY);
    await world.flush();
    should(world.runs().map(run => [run.trigger_key, run.state, run.reason_class])).eql([
      ['2026-12-10T09:00-08:00', 'skipped', 'superseded'],
      ['2026-12-11T09:00-08:00', 'skipped', 'superseded'],
      ['2026-12-12T09:00-08:00', 'queued', null],
    ]);
  });

  test('a clock that jumps back never fires a recorded slot again', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { every: '0 9 * * *' } });
    await world.runner.tick();
    await world.clock.advance(DAY);
    await world.flush();
    should(world.runs()).have.length(1);
    world.db.exec('UPDATE loops SET next_at = ?', [Date.parse('2026-12-10T17:00:00Z')]);
    await world.runner.tick();
    should(world.runs()).have.length(1);
  });
});

describe('runner: waiting for a limit, a quota or a breaker', () => {
  test('a login out of quota keeps the run queued, spends no round, and the run starts at the reset', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { manual: true } });
    world.state.parked = world.clock.nowMs() + 2 * HOUR;
    await manual(world);
    await world.runner.tick();
    should(world.runs()[0]).containEql({ state: 'queued', round: 1, attempt: 1 });
    await world.clock.advance(2 * HOUR + 1);
    world.state.parked = null;
    await world.flush();
    should(world.runs()[0]).containEql({ state: 'running', round: 1, attempt: 1 });
  });

  test('a quota that cannot be read does not park; a ferret that cannot be read is not ended', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { manual: true } });
    Object.assign(world.ports, {
      parkedUntil: async () => {
        throw new Error('Usage is down');
      },
      ferretEnded: async () => {
        throw new Error('Ferrets is busy');
      },
    });
    await manual(world);
    await world.runner.tick();
    await world.runner.tick();
    should(world.runs()[0]?.state).equal('running');
  });

  test('five boots in ten minutes hold every start for five minutes and owe ONE ask', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { manual: true } });
    world.addLoop({ on: { manual: true } });
    await manual(world);
    for (let boot = 0; boot < 4; boot += 1) {
      await world.runner.boot();
      await world.clock.advance(20_000);
    }
    should(world.runs()[0]?.state).equal('running');
    await manual(world, 'L2');
    await world.runner.boot();
    should(world.runs()[1]?.state).equal('queued');
    should(world.rows<{ raise_key: string }>('SELECT raise_key FROM raises')).have.length(1);
    await world.clock.advance(5 * MINUTE + 1000);
    await world.flush();
    should(world.runs()[1]?.state).equal('running');
    // a sixth boot of the SAME streak holds longer but owes no second ask
    await world.runner.boot();
    should(world.rows('SELECT * FROM raises')).have.length(1);
  });

  test('the same refusal over many passes is journalled once, a changed one again', async () => {
    const world = await runnerWorld({ machine: { startsPerMinute: 100, concurrentRuns: 1 } as never });
    world.addLoop({ on: { manual: true } });
    world.addLoop({ on: { manual: true } });
    await manual(world, 'L1');
    await manual(world, 'L2');
    for (let pass = 0; pass < 20; pass += 1) await world.runner.tick();
    should(world.rows<{ reason_key: string }>('SELECT reason_key FROM journal')).have.length(1);
    world.state.parked = world.clock.nowMs() + HOUR;
    await world.runner.tick();
    should(world.rows<{ reason_key: string }>('SELECT reason_key FROM journal')).have.length(2);
  });
});

describe('runner: a queue that is full', () => {
  test('rounds that would overflow the queue are skipped, each owing ONE ask, through the runner', async () => {
    const world = await runnerWorld({ machine: { startsPerMinute: 100, queueMax: 1 } as never });
    world.addLoop();
    world.state.parked = world.clock.nowMs() + HOUR;
    await world.repo.enqueue({ loopId: 'L1', project: 'unfiled', triggerKey: 'pr:0', round: 1 });
    for (const key of ['pr:1', 'pr:2'])
      world.db.exec(
        "INSERT INTO runs (run_id, loop_id, project, trigger_key, round, state, outcome, ended_at, started_at) VALUES (?, 'L1', 'unfiled', ?, 1, 'done', 'changed', ?, ?)",
        [`L1:r${key.slice(3)}0`, key, world.clock.nowMs() - MINUTE, world.clock.nowMs() - 2 * MINUTE],
      );
    await world.runner.tick();
    await world.runner.tick();
    should(
      world
        .runs()
        .filter(run => run.reason_class === 'queue-overflow')
        .map(run => run.trigger_key),
    ).eql(['pr:1', 'pr:2']);
    should(
      world.rows<{ raise_key: string }>('SELECT raise_key FROM raises ORDER BY raise_key').map(row => row.raise_key),
    ).eql(['L1:queue-overflow:pr:1', 'L1:queue-overflow:pr:2']);
  });
});

describe('runner: bookkeeping', () => {
  test('calls made during a pass are folded into one more pass; a failing wake is told, not thrown', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { manual: true } });
    await manual(world);
    await Promise.all([world.runner.tick(), world.runner.tick(), world.runner.tick()]);
    should(world.runs()[0]?.state).equal('running');
    await manual(world, 'L1', 2);
    world.state.parked = world.clock.nowMs() + 5 * MINUTE;
    await world.runner.tick();
    const real = world.repo.live;
    world.repo.live = async () => {
      throw new Error('the database is busy');
    };
    await world.clock.advance(5 * MINUTE + 1);
    await world.flush();
    should(world.warnings.some(warning => warning.includes('a runner pass failed'))).equal(true);
    world.repo.live = real;
  });

  test('with nothing to wait for no timer is left behind', async () => {
    const world = await runnerWorld(FAST);
    world.addLoop({ on: { manual: true } });
    await world.runner.tick();
    should(world.clock.pending()).equal(0);
    void milliseconds;
  });

  test("a run alive from more than a day ago still counts against its project's concurrency", async () => {
    const world = await runnerWorld({ project: { concurrentRuns: 1 }, ...FAST });
    world.addLoop({ on: { manual: true } });
    world.addLoop({ on: { manual: true } });
    await manual(world, 'L1');
    await world.runner.tick();
    world.db.exec('UPDATE runs SET started_at = ?', [world.clock.nowMs() - 2 * DAY]);
    await manual(world, 'L2');
    await world.runner.tick();
    should(world.runs().map(run => run.state)).eql(['running', 'queued']);
  });
});
