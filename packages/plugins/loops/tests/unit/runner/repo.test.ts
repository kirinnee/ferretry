import { describe, test } from 'bun:test';
import should from 'should';
import { err, ok } from '@ferretry/std';
import { RunnerRepo } from '../../../daemon/runner/repo.ts';
import { LoopsStoreError } from '../../../daemon/lib/store.ts';
import { rejection } from '../../support/rejection.ts';
import { memoryDb } from '../../support/memory-db.ts';
import { runnerWorld } from '../../support/runner-world.ts';

const spec = (n: number, extra: Record<string, unknown> = {}) => ({
  loopId: 'L1',
  project: 'unfiled',
  triggerKey: `pr:${String(n)}`,
  round: 1,
  ...extra,
});

describe('RunnerRepo', () => {
  test("numbers a loop's runs L1:r1, L1:r2… and never writes a recorded key or source event twice", async () => {
    const world = await runnerWorld();
    world.addLoop();
    should(await world.repo.enqueue(spec(1, { sourceEvent: 'pulls:a' }))).equal(true);
    should(await world.repo.enqueue(spec(2))).equal(true);
    should(await world.repo.enqueue(spec(1))).equal(false);
    should(await world.repo.enqueue(spec(9, { sourceEvent: 'pulls:a' }))).equal(false);
    should(world.runs().map(run => run.run_id)).eql(['L1:r1', 'L1:r2']);
    should(world.rows<{ n: number }>("SELECT n FROM run_counters WHERE loop_id = 'L1'")[0]?.n).equal(2);
  });

  test('a skipped enqueue is recorded ended, with its class and sentence', async () => {
    const world = await runnerWorld();
    world.addLoop();
    await world.repo.enqueue(spec(1, { skip: { reasonClass: 'stop-rule', text: 'x'.repeat(400) } }));
    should(world.runs()[0]).containEql({ state: 'skipped', reason_class: 'stop-rule' });
    should(world.rows<{ text: string }>('SELECT text FROM run_notes')[0]?.text).have.length(300);
    should(world.rows<{ ended_at: number }>('SELECT ended_at FROM runs')[0]?.ended_at).equal(world.clock.nowMs());
  });

  test('a replayed enqueue (the same key, after a crash) writes nothing and says so', async () => {
    const world = await runnerWorld();
    world.addLoop();
    await world.repo.enqueue(spec(1));
    world.db.exec('DELETE FROM runs');
    should(await world.repo.enqueue(spec(1))).equal(false);
  });

  test('ingest writes the new runs and the cursor together, and a repeat of the same batch is nothing', async () => {
    const world = await runnerWorld();
    world.addLoop();
    should(
      await world.repo.ingest('pulls', 5, [
        spec(1, { sourceEvent: 'pulls:e1' }),
        spec(1, { sourceEvent: 'pulls:e1' }),
        spec(2, { sourceEvent: 'pulls:e2' }),
      ]),
    ).equal(2);
    should(await world.repo.cursor('pulls')).equal(5);
    should(await world.repo.ingest('pulls', 5, [spec(3, { sourceEvent: 'pulls:e3' })])).equal(1);
    should(world.runs()).have.length(3);
    should(await world.repo.cursor('nothing')).equal(0);
  });

  test('guarded writes answer false when the run is not in the state they need', async () => {
    const world = await runnerWorld();
    world.addLoop();
    await world.repo.enqueue(spec(1));
    should(await world.repo.markFerret('L1:r1', 'fy-a', 1)).equal(false);
    should(await world.repo.markRunning('L1:r1')).equal(false);
    should(await world.repo.finish('L1:r1', { state: 'failed', outcome: null, reasonClass: null, usd: null })).equal(
      false,
    );
    should(await world.repo.claim('L1:r1')).equal(true);
    should(await world.repo.claim('L1:r1')).equal(false);
    should(await world.repo.skip('L1:r1', { reasonClass: 'superseded', text: 'x' })).equal(false);
    should(await world.repo.halt('L1', 'L1:r1', 'dead-worker', 2)).equal(true);
    should(await world.repo.halt('L1', 'L1:r1', 'dead-worker', 2)).equal(false);
    const base = await world.repo.run('L1:r1');
    should(base).not.equal(undefined);
    if (base !== undefined) should(await world.repo.retry({ ...base, runId: 'nope' })).equal(false);
  });

  test('a run closed by a report keeps its outcome when the runner finishes it', async () => {
    const world = await runnerWorld();
    world.addLoop();
    await world.repo.enqueue(spec(1));
    await world.repo.claim('L1:r1');
    await world.repo.markRunning('L1:r1');
    world.db.exec("UPDATE runs SET outcome = 'changed'");
    await world.repo.finish('L1:r1', { state: 'stopped', outcome: 'no-report', reasonClass: 'timeout', usd: 1 });
    should(world.runs()[0]?.outcome).equal('changed');
  });

  test('every list read pages past one page and keeps its order (live, ended, loops)', async () => {
    const world = await runnerWorld();
    for (let loop = 0; loop < 420; loop += 1) world.addLoop();
    for (let n = 1; n <= 420; n += 1)
      for (const [round, state, endedAt] of [
        [1, 'running', null],
        [2, 'done', 1000],
      ] as const)
        world.db.exec(
          "INSERT INTO runs (run_id, loop_id, project, trigger_key, round, state, started_at, ended_at) VALUES (?, ?, 'unfiled', 'k', ?, ?, 1, ?)",
          [`L${String(n)}:r${String(round)}`, `L${String(n)}`, round, state, endedAt],
        );
    should(await world.repo.loops()).have.length(420);
    should(await world.repo.live()).have.length(420);
    // every end time equal: the page boundary falls inside the tie, so the sequence must carry the cursor
    const ended = await world.repo.endedSince(0);
    should(ended).have.length(420);
    should(ended.map(row => row.seq)).eql([...ended.map(row => row.seq)].sort((a, b) => a - b));
    should(new Set(ended.map(row => row.runId)).size).equal(420);
  });

  test("the day's usage, the journal memory and the boots read back what was written", async () => {
    const world = await runnerWorld();
    world.addLoop();
    await world.repo.enqueue(spec(1));
    await world.repo.claim('L1:r1');
    should(await world.repo.usage(0, world.clock.nowMs() - 60_000)).eql([
      { loopId: 'L1', project: 'unfiled', runs: 1, usd: 0, unknown: 1, lastMinute: 1 },
    ]);
    await world.repo.journal('L1', 'note', 'a', 'first');
    await world.repo.journal('L1', 'note', 'b', 'second');
    await world.repo.journal(null, 'note', 'usage-down', 'machine');
    should([...(await world.repo.lastReasons())]).eql([
      ['L1', 'b'],
      [null, 'usage-down'],
    ]);
    await world.repo.boot();
    await world.clock.advance(1000);
    await world.repo.boot();
    should(await world.repo.bootsSince(0)).have.length(2);
    should(await world.repo.queuedCount('L1')).equal(0);
    should(await world.repo.lastReport('L1', 'pr:1')).equal(null);
  });

  test('the journal and the boots stay small', async () => {
    const world = await runnerWorld();
    for (let n = 0; n < 530; n += 1) await world.repo.journal(null, 'note', `k${String(n)}`, 'x');
    should(world.rows('SELECT * FROM journal')).have.length(500);
    await world.repo.boot();
    await world.clock.advance(2 * 86_400_000);
    await world.repo.boot();
    should(world.rows('SELECT * FROM boots')).have.length(1);
  });

  test('a raise is written once however often it is decided', async () => {
    const world = await runnerWorld();
    should(await world.repo.raise('k', null, 'a')).equal(true);
    should(await world.repo.raise('k', null, 'a')).equal(false);
    should(world.rows('SELECT * FROM raises')).have.length(1);
  });

  test('empty answers read as nothing, and a database that fails throws a store error', async () => {
    const empty = new RunnerRepo(
      { ...memoryDb(), read: async () => ok([]) as never, page: async () => ok([]) as never },
      () => 0,
    );
    should(await empty.queuedCount('L1')).equal(0);
    should(await empty.lastReport('L1', 'k')).equal(null);
    should(await empty.cursor('s')).equal(0);
    should(await empty.run('L1:r1')).equal(undefined);
    const failing = new RunnerRepo(
      {
        ...memoryDb(),
        read: async () => err({ kind: 'timeout' }) as never,
        page: async () => err({ kind: 'timeout' }) as never,
        mutate: async () => err({ kind: 'timeout' }) as never,
      },
      () => 0,
    );
    should(await rejection(failing.run('x'))).be.instanceOf(LoopsStoreError);
    should(await rejection(failing.live())).be.instanceOf(LoopsStoreError);
    should(await rejection(failing.raise('k', null, 't'))).be.instanceOf(LoopsStoreError);
  });
});

describe('RunnerRepo: one loop and one key', () => {
  test('a loop is read by its id, and a key and round name their run', async () => {
    const world = await runnerWorld();
    world.addLoop();
    should(await world.repo.loopById('L1')).containEql({ id: 'L1', state: 'on', project: 'unfiled' });
    should(await world.repo.loopById('L9')).equal(undefined);
    await world.repo.enqueue(spec(1));
    should(await world.repo.runIdOf(spec(1))).equal('L1:r1');
    should(String(await rejection(world.repo.runIdOf(spec(2))))).containEql('no run holds L1 pr:2 round 1');
  });
});
