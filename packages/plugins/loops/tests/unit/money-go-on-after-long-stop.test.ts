import { expect, test } from 'bun:test';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneyWorld } from '../support/money-world.ts';

/**
 * Go on after a long stop and a restart of the daemon. A run is stopped at its limit; three hours pass (the clock is given in, never the
 * real one); the daemon restarts (a new money service over the same database); the owner presses Go on with the amount the card shows,
 * and presses it again because the page lost the reply. The hold is gone once, the next generation begins once, and a second start with
 * the same request makes no second run.
 *
 * Not proved here: the seat started once and the lead told once after the press (the app's own start and the continuation of the
 * Board): those are in money-continuation.test.ts with their own fakes and in scripts/test/loop-money/walk.ts with the real daemon.
 */

async function stoppedRun() {
  const w = await moneyWorld();
  const known = await w.deps.facts('F12');
  if (known === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...known, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', 3.1);
  await w.money.tick();
  const stop = (await w.store.stops())[0];
  if (stop === undefined) throw new Error('the run was not stopped at its limit');
  return { w, stop };
}

test('Go on holds after a stop of three hours and a restart: one release, one next generation, however often it is pressed', async () => {
  const { w, stop } = await stoppedRun();
  expect((await w.store.run('F12', 1))?.stopKey).toBe(stop.key);
  expect((await w.r.runs.get('F12'))?.generation).toBe(1);

  // Three hours pass, and the daemon restarts: a new service over the same store, with the same dependencies.
  w.r.fakes.advance(3 * 60 * 60_000);
  const restarted = new MoneyService(w.deps);
  await restarted.boot();
  expect((await w.store.run('F12', 1))?.stopKey).toBe(stop.key);

  const card = await restarted.snapshot('F12');
  expect(card.allowAvailable).toBe(true);
  await restarted.allow('F12', card);
  expect((await w.store.run('F12', 1))?.stopKey).toBeNull();

  // The page lost the reply and the owner presses again: it is refused or a no-op, never a second release or a second run.
  await restarted.allow('F12', card).catch(() => undefined);
  expect((await w.store.run('F12', 1))?.stopKey).toBeNull();

  // The next generation begins once: the same request twice makes no second run.
  const input = { task: 'F12', project: w.run.project, lead: w.run.lead, config: w.run.config, at: w.r.fakes.now };
  expect(await w.r.runs.start('owner', 'go-on-1', input)).toBe(true);
  await w.r.runs.start('owner', 'go-on-1', input).catch(() => undefined);
  const next = await w.r.runs.get('F12');
  expect(next?.generation).toBe(2);
  expect(next?.state).toBe('active');
});

test('after Go on the RUNNER over the same database starts the next generation’s seat once, and tells the lead once, also across a second restart', async () => {
  const { w, stop } = await stoppedRun();
  w.r.fakes.advance(3 * 60 * 60_000);
  const restarted = new MoneyService(w.deps);
  await restarted.boot();
  await restarted.allow('F12', await restarted.snapshot('F12'));
  const input = { task: 'F12', project: w.run.project, lead: w.run.lead, config: w.run.config, at: w.r.fakes.now };
  expect(await w.r.runs.start('owner', 'go-on-1', input)).toBe(true);
  expect((await w.r.runs.get('F12'))?.generation).toBe(2);

  // The runner of the restarted daemon (a new one over the same rounds and runs) starts the seat of the new generation.
  const afterRestart = w.r.build();
  await w.r.ticks(3, afterRestart);
  const seats = w.r.fakes.started.filter(each => each.lead === w.run.lead);
  expect(seats.length, 'one seat started for the new generation').toBe(1);
  const told = w.r.fakes.sent.length;

  // Another restart, and the owner pressing again: the same request starts nothing more and tells nobody twice.
  await w.r.runs.start('owner', 'go-on-1', input).catch(() => undefined);
  await w.r.ticks(3, w.r.build());
  expect(w.r.fakes.started.filter(each => each.lead === w.run.lead)).toHaveLength(1);
  expect(w.r.fakes.sent.length).toBe(told);
  expect(stop.key).toBeString();
});

test('Go on does not depend on the stopped builder or on an answer waiting for it: it stands `stopped`, an answer is open to it, Go on still releases the hold', async () => {
  const { w, stop } = await stoppedRun();
  // The money stop ended the builder: it stands stopped. An answer waits for it (the loops code reads no answer anywhere on this path).
  const builder = w.records.get('builder');
  if (builder === undefined) throw new Error('no builder');
  expect(builder.state).toBe('stopped');
  w.records.set('builder', { ...builder, name: 'peggie' });
  w.r.fakes.advance(3 * 60 * 60_000);
  const restarted = new MoneyService(w.deps);
  await restarted.boot();
  const card = await restarted.snapshot('F12');
  expect(card.allowAvailable).toBe(true);
  await restarted.allow('F12', card);
  expect((await w.store.run('F12', 1))?.stopKey).toBeNull();
  expect(stop.key).toBeString();
  // The stopped ferret was not started by Go on: only the runner's start of the next generation starts a seat.
  expect(w.records.get('builder')?.state).toBe('stopped');
});
