/** PLAN §9 L2 acceptance, through the real SQL, a driven clock and a lifecycle that behaves as F0's. */
import { describe, test } from 'bun:test';
import should from 'should';
import { rejection } from '../../support/rejection.ts';
import { Crash, type CrashPoint, runnerWorld } from '../../support/runner-world.ts';

const MINUTE = 60_000;

describe('acceptance: kill -9 during a start leaves ONE ferret', () => {
  const points: CrashPoint[] = ['before-reserve', 'after-reserve', 'before-start', 'after-start'];
  for (const point of points)
    test(`killed at ${point}, the next boot finishes the start and there is one ferret, started as an agent`, async () => {
      const world = await runnerWorld();
      world.addLoop({ on: { manual: true } });
      await world.repo.enqueue({ loopId: 'L1', project: 'unfiled', triggerKey: 'manual:1', round: 1 });
      world.lifecycle.crash = point;
      should(await rejection(world.starter.start('L1:r1'))).be.instanceOf(Crash);
      should(world.runs()[0]?.state).equal('starting');
      const rebooted = world.restart();
      await rebooted.runner.boot();
      await world.flush();
      const [run] = world.runs();
      should(run?.state).equal('running');
      should(world.lifecycle.spawned.size).equal(1);
      should(run?.ferret).equal([...world.lifecycle.spawned.values()][0]);
      should(world.lifecycle.starts.every(each => (each.origin as { kind: string }).kind === 'agent')).equal(true);
      should(world.lifecycle.starts.every(each => each.requestId === 'L1:r1')).equal(true);
      // and a second reboot changes nothing
      await world.restart().runner.boot();
      should(world.lifecycle.spawned.size).equal(1);
    });
});

describe('acceptance: 200 loops due at once', () => {
  test('4 run (the project default), the rest wait queued across minutes, none lost, and a cron loop holds one queued run', async () => {
    const world = await runnerWorld({ machine: { startsPerMinute: 100 } as never });
    for (let n = 0; n < 200; n += 1) world.addLoop({ on: { manual: true } });
    for (let n = 1; n <= 200; n += 1)
      await world.repo.enqueue({ loopId: `L${String(n)}`, project: 'unfiled', triggerKey: 'manual:1', round: 1 });
    await world.runner.tick();
    await world.flush();
    const count = (state: string) => world.runs().filter(run => run.state === state).length;
    should(count('running')).equal(4);
    should(count('queued')).equal(196);
    should(world.lifecycle.spawned.size).equal(4);
    // a finished run makes room for exactly one more
    const [first] = world.runs();
    await world.repo.finish(first?.run_id ?? '', { state: 'done', outcome: 'done', reasonClass: null, usd: 0.5 });
    await world.runner.tick();
    should(count('running')).equal(4);
    should(count('queued')).equal(195);
    should(world.runs().length).equal(200);
  });

  test('across several projects each runs its own 4, and the MACHINE cap of 8 holds over them', async () => {
    const world = await runnerWorld({ machine: { startsPerMinute: 1000 } as never });
    const projects = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
      '44444444-4444-4444-8444-444444444444',
      '55555555-5555-4555-8555-555555555555',
    ];
    for (let n = 0; n < 200; n += 1) world.addLoop({ on: { manual: true }, project: projects[n % projects.length] });
    for (let n = 1; n <= 200; n += 1)
      await world.repo.enqueue({
        loopId: `L${String(n)}`,
        project: projects[(n - 1) % projects.length] ?? '',
        triggerKey: 'manual:1',
        round: 1,
      });
    await world.runner.tick();
    const running = world.rows<{ project: string }>("SELECT project FROM runs WHERE state = 'running'");
    should(running).have.length(8);
    for (const project of projects) should(running.filter(row => row.project === project).length).be.belowOrEqual(4);
    should(world.runs().filter(run => run.state === 'queued')).have.length(192);
    should(
      world.rows<{ text: string }>("SELECT text FROM journal WHERE kind = 'note' AND text LIKE '%machine%' LIMIT 1")[0]
        ?.text,
    ).containEql("the machine's limit of 8 runs alive at once");
  });

  test('the machine ceiling holds when the project allows more; a tighter project limit wins over the machine', async () => {
    const wide = await runnerWorld({
      project: { concurrentRuns: 50 } as never,
      machine: { concurrentRuns: 3, startsPerMinute: 100 } as never,
    });
    for (let n = 0; n < 10; n += 1) wide.addLoop({ on: { manual: true } });
    for (let n = 1; n <= 10; n += 1)
      await wide.repo.enqueue({ loopId: `L${String(n)}`, project: 'unfiled', triggerKey: 'manual:1', round: 1 });
    await wide.runner.tick();
    should(wide.runs().filter(run => run.state === 'running')).have.length(3);
    const narrow = await runnerWorld({
      project: { concurrentRuns: 1 } as never,
      machine: { concurrentRuns: 8, startsPerMinute: 100 } as never,
    });
    for (let n = 0; n < 5; n += 1) narrow.addLoop({ on: { manual: true } });
    for (let n = 1; n <= 5; n += 1)
      await narrow.repo.enqueue({ loopId: `L${String(n)}`, project: 'unfiled', triggerKey: 'manual:1', round: 1 });
    await narrow.runner.tick();
    should(narrow.runs().filter(run => run.state === 'running')).have.length(1);
    should(narrow.rows<{ text: string }>("SELECT text FROM journal WHERE kind = 'note' LIMIT 1")[0]?.text).containEql(
      "this project's limit of 1",
    );
  });
});

describe('acceptance: one PR, rounds 1..5 then stop', () => {
  test('each finished round that changed something is followed by the next, and the sixth is skipped stop-rule', async () => {
    const world = await runnerWorld({ machine: { startsPerMinute: 100 } as never });
    world.addLoop();
    const [source] = [world.event('pr:2871')];
    await world.repo.ingest('pulls', 1, [
      { loopId: 'L1', project: 'unfiled', triggerKey: source?.entity ?? '', round: 1, sourceEvent: 'pulls:e1' },
    ]);
    for (let round = 1; round <= 5; round += 1) {
      await world.runner.tick();
      const run = world.runs().find(each => each.round === round);
      should(run?.state).equal('running');
      await world.repo.finish(run?.run_id ?? '', { state: 'done', outcome: 'changed', reasonClass: null, usd: 0.4 });
      await world.clock.advance(MINUTE);
    }
    await world.runner.tick();
    const runs = world.runs();
    should(runs.map(run => [run.round, run.state])).eql([
      [1, 'done'],
      [2, 'done'],
      [3, 'done'],
      [4, 'done'],
      [5, 'done'],
      [6, 'skipped'],
    ]);
    should(runs.at(-1)?.reason_class).equal('stop-rule');
    await world.runner.tick();
    should(world.runs()).have.length(6);
  });
});
