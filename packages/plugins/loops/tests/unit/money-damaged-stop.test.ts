import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import { moneyRecovery } from '../../daemon/lib/rounds/money-recovery.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { moneyWorld } from '../support/money-world.ts';

/** A run stopped for money, whose saved stop details are then damaged by hand; a good stop could sit beside it. */
async function damaged() {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', 3.1);
  await w.money.tick();
  const good = (await w.store.stops())[0];
  if (good === undefined) throw new Error('no stop');
  await new LoopsStore(w.r.w.db).writeSelf(
    'test-damage',
    {},
    [{ sql: 'UPDATE round_money_stops SET details = ? WHERE key = ?', params: ['{not json', good.key] }],
    { entity: 'round', id: 'money' },
  );
  const recovery = moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: {
      facts: async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true }),
      hold: async () => ({ stage: 'stalled', title: 'Sort the pine ledger', lastReason: 'money stop' }) as never,
    },
  });
  return { w, key: good.key, recovery };
}

test('o: a damaged stop keeps its runs (from the runs table), makes up no time and is not "settled"', async () => {
  const { w, key, recovery } = await damaged();
  const stop = (await w.store.stops()).find(each => each.key === key);
  expect(stop?.damaged).toBe(true);
  expect(stop?.runs.map(run => run.task)).toEqual([w.run.task]);
  expect(stop?.timeZone).toBe('');
  expect(await recovery.pending(key)).toBe(true);
});

test('o: the item of a damaged stop is raised ONCE, names the task, says no time, and stays open through three passes', async () => {
  const { key, recovery, w } = await damaged();
  const store = new StubAsksV2Store();
  const asks = store.view('loops');
  const items = moneyItems({ displayZone: () => undefined, recoveryPending: recovery.pending, asks: () => asks });
  for (let pass = 0; pass < 3; pass++) await items.reconcile(await w.store.stops());
  const open = (await asks.find({ state: ['open'] })).rows;
  expect(open).toHaveLength(1);
  const shown = await asks.show(open[0]!.id);
  expect(shown?.raiseKey).toBe(`loops.money:${key}`);
  const text = JSON.stringify(shown);
  expect(text).toContain(`${w.run.task} stopped`);
  expect(text).toContain('This stop could not be read. Your work is kept. Choose Go on, New spec or Drop it.');
  expect(text).not.toMatch(/1970|UTC/u);
});

test('o: when the run no longer carries the key (Go on ended the stop) the item closes', async () => {
  const { w, key, recovery } = await damaged();
  const asks = new StubAsksV2Store().view('loops');
  const items = moneyItems({ displayZone: () => undefined, recoveryPending: recovery.pending, asks: () => asks });
  await items.reconcile(await w.store.stops());
  await w.store.clearStop(w.run, w.r.fakes.now);
  expect(await recovery.pending(key)).toBe(false);
  await items.reconcile(await w.store.stops());
  expect((await asks.find({ state: ['open'] })).rows).toHaveLength(0);
});
