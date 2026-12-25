import { expect, test } from 'bun:test';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import { moneyWorld } from '../support/money-world.ts';

/**
 * An OLD spend figure of a RUNNING ferret is not a current one. Usage keeps the figure it last read, with the time of that read, when it
 * cannot read on (the price list is gone, the reader is behind or hangs). Loops then counts the figure as a floor but says it does not
 * know what the ferret spends now: new starts wait (and it heals by itself), the five minutes of today's clock begin when the figure
 * turns old, and the stop needs two looks in a row. A figure already over its limit stops at once, old or not.
 *
 * Usage's half (the price list kept with its old time and why; the next ferret picked anew each time) is proved with the REAL reader in
 * usage/tests/unit/context/session-spend.test.ts. The two halves meet at `readAtMs` and `incompleteBecause`.
 */

type World = Awaited<ReturnType<typeof moneyWorld>>;

const read = (usd: number, at: number, why?: 'price-list'): SessionSpend => ({
  status: 'read',
  readAtMs: at,
  ...(why === undefined ? {} : { incompleteBecause: why }),
  turns: 1,
  calls: 1,
  inputTokens: 1,
  cachedInputTokens: 0,
  outputTokens: 1,
  cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
});

/** A run with one live builder named `peggie` whose figure Usage no longer keeps fresh. */
async function frozen(usd: number, why?: 'price-list'): Promise<World> {
  const w = await moneyWorld();
  await w.add('builder', 0);
  const record = w.records.get('builder');
  if (record === undefined) throw new Error('no builder');
  w.records.set('builder', { ...record, name: 'peggie' });
  w.spends.set('builder', read(usd, w.r.fakes.now, why));
  w.frozen.add('builder');
  return w;
}

/** Looks every 15 seconds, as the money job does. */
const looks = async (w: World, ms: number, each: () => Promise<unknown> = async () => await w.money.tick()) => {
  for (let passed = 0; passed < ms; passed += 15_000) {
    w.r.fakes.advance(15_000);
    await each();
  }
};

const HOLD =
  'No new ferret may start until spend is known. We do not know yet what peggie has spent. We check again by ourselves.';
const NO_PRICES =
  'No new ferret may start until spend is known. The price list could not be read, so we cannot say what peggie has spent. We check again by ourselves.';

test('the price list cannot be read: the figure counts, new starts wait and heal, the run stops at five minutes, in true words, once', async () => {
  const w = await frozen(0.8, 'price-list');
  // 60 seconds: still a current figure.
  await looks(w, 60_000);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
  // Past 75 seconds the figure is old: starts wait, and it says it passes by itself.
  await looks(w, 30_000);
  const waiting = await w.money.check(w.run, true);
  expect(waiting).toMatchObject({
    kind: 'refuse',
    because: 'price-list',
    sentence: NO_PRICES,
    refusal: { kind: 'unknown', passes: true },
  });
  // Today's clock: five minutes from when it turned old, two looks in a row, then the stop. Never before.
  await looks(w, 4 * 60_000);
  expect(await w.store.stops()).toHaveLength(0);
  await looks(w, 90_000);
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toBe('Stopped: the price list could not be read, so we cannot say what peggie has spent.');
  expect(w.stopped).toContain('builder');
  expect(new Set(w.told.flat().map(each => each.key)).size).toBe(1);
  // Nothing more is raised for the same stop.
  await looks(w, 60_000);
  expect(await w.store.stops()).toHaveLength(1);
});

test('the price list comes back after three minutes: no stop, and starts go on', async () => {
  const w = await frozen(0.8, 'price-list');
  await looks(w, 180_000);
  expect((await w.money.check(w.run, true)).kind).toBe('refuse');
  w.frozen.delete('builder');
  await looks(w, 15_000);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
  await looks(w, 10 * 60_000);
  expect(await w.store.stops()).toHaveLength(0);
  expect(w.stopped).toEqual([]);
});

test('a reader that hangs on one transcript: the member turns unknown and the run stops after the grace, in its own words', async () => {
  const w = await frozen(0.8);
  await looks(w, 90_000);
  const held = await w.money.check(w.run, true);
  expect(held.kind === 'allow' ? '' : held.sentence).toBe(HOLD);
  await looks(w, 5 * 60_000 + 30_000);
  expect((await w.store.stops())[0]?.sentence).toBe(
    'Stopped: for five minutes we could not find out what peggie has spent.',
  );
});

test('a figure over its limit AND old stops at once: a floor is enough', async () => {
  const w = await frozen(3.5, 'price-list');
  await looks(w, 90_000);
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toContain('Used $3.50');
  expect(w.stopped).toContain('builder');
});

test('an idle live member whose reads stay fresh never turns unknown over half an hour', async () => {
  const w = await moneyWorld();
  await w.add('builder', 0.5);
  await looks(w, 30 * 60_000);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
  expect(await w.store.stops()).toHaveLength(0);
});

test('a night asleep is no five minutes: the first look after it does not stop, five watched minutes do', async () => {
  const w = await frozen(0.8);
  await looks(w, 90_000);
  // Eight hours with no look at all (the computer slept): the next look counts at most 30 seconds of it.
  w.r.fakes.advance(8 * 3_600_000);
  await w.money.tick();
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(0);
  await looks(w, 5 * 60_000 + 60_000);
  expect(await w.store.stops()).toHaveLength(1);
});

test('the stop for an old figure needs two looks in a row, also when the five minutes were already counted before a restart', async () => {
  const w = await frozen(0.8);
  const saved = await w.store.run(w.run.task, w.run.generation);
  if (saved === undefined) throw new Error('no stored run');
  // A restart: the stored clock already stands at five minutes, but this daemon has seen the figure old at no look yet.
  await looks(w, 90_000, async () => undefined);
  await w.store.unknown(w.run, 5 * 60_000);
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(0);
  w.r.fakes.advance(15_000);
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(1);
});
