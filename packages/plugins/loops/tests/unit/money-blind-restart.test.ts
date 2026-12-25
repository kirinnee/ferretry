/**
 * Blind and then a restart, with the REAL items and an Asks that checks ids and words: a stop that could not be written before the restart
 * and cannot be written after it either is still that ONE stop with that ONE item, and nothing goes on by itself.
 */
import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import type { BlindItem } from '../../daemon/lib/rounds/money-blind.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { LoopsStoreError } from '../../daemon/lib/store.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';

type World = Awaited<ReturnType<typeof moneyWorld>>;

const WRITES = [
  'rememberRun',
  'setAllowedLimits',
  'rememberGoodLook',
  'admit',
  'ended',
  'final',
  'closeMembership',
  'unknown',
  'stop',
];

/** A full disk: the loops database can be read, nothing can be written (the end of a run stands in the same file). */
function fullDisk(w: World): () => void {
  const store = w.store as unknown as Record<string, unknown>;
  const kept = new Map(WRITES.map(name => [name, store[name]]));
  const stopRun = w.deps.stopRun;
  const full = async (): Promise<never> => {
    throw new LoopsStoreError({ kind: 'failed', message: 'database or disk is full' });
  };
  for (const name of WRITES) store[name] = full;
  w.deps.stopRun = full;
  return () => {
    w.deps.stopRun = stopRun;
    for (const [name, value] of kept) store[name] = value;
  };
}

/** The world with the real items: `restart()` gives a new watcher over the same home, the same Ferrets and the same Asks. */
async function withItems() {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true });
  const store = new StubAsksV2Store();
  const asks = store.view('loops');
  let now: MoneyService;
  const items = moneyItems({
    asks: () => asks,
    displayZone: () => 'America/Los_Angeles',
    inMemory: () => now.memoryKeys(),
    recoveryPending: async key => (await w.store.stopSnapshot(key)) !== undefined,
  });
  w.deps.tell = async stops => await items.reconcile(stops);
  (w.deps as unknown as { raise: (item: BlindItem) => Promise<void> }).raise = async item => {
    await asks.raise(
      { kind: 'reply', title: item.title, why: item.why, context: item.context, urgency: 2, raisedBy: 'daemon' },
      { requestId: `money-item:${item.key}`, raiseKey: `loops.money:${item.key}` },
    );
  };
  // Ferrets says who stopped them: a plugin.
  (w.ferrets as unknown as { causes: FerretsApi['causes'] }).causes = async () =>
    ({
      kind: 'read',
      causes: [
        { at: new Date(w.r.fakes.now).toISOString(), act: 'stop', actor: { kind: 'plugin', id: 'loops' }, bootId: 'b' },
      ],
    }) as never;
  const restart = (): MoneyService => {
    now = new MoneyService(w.deps);
    return now;
  };
  const open = async (): Promise<readonly string[]> => {
    const rows = (await asks.find({ keyPrefix: 'loops.money:', state: ['open'], limit: 100 })).rows;
    return await Promise.all(rows.map(async row => (await asks.show(row.id))?.raiseKey ?? ''));
  };
  return { w, store, restart, open };
}

test('a restart while the disk is still full: the stop is written later, under the key of the first item, which stays open', async () => {
  const { w, store, restart, open } = await withItems();
  const first = restart();
  await w.add('builder', 0.5);
  await first.tick();
  const back = fullDisk(w);
  await elapse(w, 6 * 60_000, () => first.tick());
  await first.tick();
  expect(w.stopped).toContain('builder');
  const item = await open();
  expect(item).toHaveLength(1);

  w.r.fakes.advance(120_000);
  const again = restart();
  await again.tick();
  w.r.fakes.advance(15_000);
  await again.tick();
  expect(await w.store.stops()).toHaveLength(0);
  expect(await open()).toEqual(item);

  back();
  w.r.fakes.advance(15_000);
  await again.tick();
  const stops = await w.store.stops();
  expect(stops.map(stop => `loops.money:${stop.key}`)).toEqual([...item]);
  expect((await w.store.run(w.run.task, w.run.generation))?.stopKey).toBe(stops[0]?.key ?? 'none');
  expect((await again.check(w.run, true, 'next-seat')).kind).not.toBe('allow');
  await again.tick();
  expect(await open()).toEqual(item);
  expect(store.asks.size).toBe(1);
});

test('good looks between two saved ones do not change the key: the stop after a restart belongs to the first item', async () => {
  const { w, store, restart, open } = await withItems();
  const first = restart();
  await w.add('builder', 0.5);
  await first.tick();
  for (let look = 0; look < 3; look += 1) {
    w.r.fakes.advance(15_000);
    await first.tick();
  }
  const back = fullDisk(w);
  await elapse(w, 6 * 60_000, () => first.tick());
  await first.tick();
  const item = await open();
  expect(item).toHaveLength(1);
  back();
  w.r.fakes.advance(120_000);
  const again = restart();
  await again.tick();
  await again.tick();
  expect((await w.store.stops()).map(stop => `loops.money:${stop.key}`)).toEqual([...item]);
  expect(await open()).toEqual(item);
  expect(store.asks.size).toBe(1);
});

test('nobody works for a loop, one run waits for its owner since days: a full disk tells nobody that its ferrets were stopped', async () => {
  const { w, restart, open } = await withItems();
  await w.add('builder', 0.5);
  await w.ferrets.stop('builder' as never, 'polite');
  w.deps.runs.active = async () => {
    throw new LoopsStoreError({ kind: 'failed', message: 'database or disk is full' });
  };
  fullDisk(w);
  const money = restart();
  // The look says its fault to the job; the next one comes all the same.
  const look = async (): Promise<unknown> => await money.tick().catch(() => undefined);
  await elapse(w, 8 * 60_000, look);
  await look();
  expect(await open()).toEqual([]);
});
