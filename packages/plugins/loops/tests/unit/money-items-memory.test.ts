import { expect, test } from 'bun:test';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import type { MoneyStop } from '../../daemon/lib/rounds/money-store.ts';

/**
 * A stop that is decided but could not be written (the database is away) has its item raised from memory under the key the written stop will have.
 * The REAL `moneyItems` and a stub of Asks that keeps items: while the stop is only in memory the item stays open over every reconcile; once the stop is
 * written it stays and no second item is raised.
 */
type Item = { id: string; raiseKey: string; state: 'open' | 'closed' };

function asksStub() {
  const items: Item[] = [];
  const closed: string[] = [];
  const raised: string[] = [];
  const api = {
    find: async (query: { key?: string; keyPrefix?: string; state?: readonly string[] }) => ({
      rows: items.filter(
        item =>
          (query.key === undefined || item.raiseKey === query.key) &&
          (query.keyPrefix === undefined || item.raiseKey.startsWith(query.keyPrefix)) &&
          (query.state === undefined || query.state.includes(item.state === 'open' ? 'open' : 'archived')),
      ),
    }),
    raise: async (_input: unknown, meta: { raiseKey: string }) => {
      raised.push(meta.raiseKey);
      items.push({ id: `ask-${String(items.length + 1)}`, raiseKey: meta.raiseKey, state: 'open' });
      return `ask-${String(items.length)}`;
    },
    show: async (id: string) => items.find(item => item.id === id),
    close: async (id: string) => {
      closed.push(id);
      const item = items.find(each => each.id === id);
      if (item !== undefined) item.state = 'closed';
    },
  };
  return { api: api as never, items, closed, raised };
}

const KEY = 'unknown:blind:F12:1';
const stopOf = (): MoneyStop =>
  ({
    key: KEY,
    scope: 'unknown',
    subject: 'x',
    dayStart: 0,
    sentence: 'Ferretry could not save what this run spent.',
    at: 0,
    runs: [{ task: 'F12', generation: 1, folder: '/work/x', title: 'Task F12' }],
    resetsAtMs: 0,
    timeZone: 'UTC',
  }) as MoneyStop;

test('the item of a stop that exists only in memory stays open over three reconciles with no stops; the written stop keeps it and raises no second one', async () => {
  const asks = asksStub();
  const memory = new Set<string>([KEY]);
  const items = moneyItems({ asks: () => asks.api, displayZone: () => 'UTC', inMemory: () => memory });
  // The item was raised from memory (as `BlindWatch.carryOut` does), under the key the written stop will have.
  await items.reconcile([stopOf()]);
  expect(asks.raised).toEqual([`loops.money:${KEY}`]);
  // The database is away: the stop is not in the store's list, only in memory.
  for (let look = 0; look < 3; look += 1) await items.reconcile([]);
  expect(asks.closed).toEqual([]);
  expect(asks.items.map(item => item.state)).toEqual(['open']);
  // The record is written: the stop is in the list again, still in memory for one more look, then forgotten.
  await items.reconcile([stopOf()]);
  memory.clear();
  await items.reconcile([stopOf()]);
  expect(asks.raised).toEqual([`loops.money:${KEY}`]);
  expect(asks.closed).toEqual([]);
  expect(asks.items.map(item => item.state)).toEqual(['open']);
});

test('without the memory input the same item IS closed (the old behaviour: why the input exists)', async () => {
  const asks = asksStub();
  const items = moneyItems({ asks: () => asks.api, displayZone: () => 'UTC' });
  await items.reconcile([stopOf()]);
  await items.reconcile([]);
  expect(asks.closed).toEqual(['ask-1']);
});

test('an item whose key is NOT in memory and not in the stops is still closed (the input never keeps a settled item open)', async () => {
  const asks = asksStub();
  const memory = new Set<string>(['some-other-stop']);
  const items = moneyItems({ asks: () => asks.api, displayZone: () => 'UTC', inMemory: () => memory });
  await items.reconcile([stopOf()]);
  await items.reconcile([]);
  expect(asks.closed).toEqual(['ask-1']);
});
