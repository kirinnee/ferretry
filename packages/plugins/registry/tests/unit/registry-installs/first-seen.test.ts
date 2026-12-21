import { expect, test } from 'bun:test';
import {
  EMPTY_FIRST_SEEN,
  FIRST_SEEN_KEEP_MS,
  FIRST_SEEN_MOST,
  FirstSeenLedger,
  FirstSeenStateSchema,
  pruned,
  type FirstSeenState,
  type FirstSeenStore,
} from '../../../daemon/lib/registry-installs/first-seen.ts';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const DAY = 86_400_000;
const key = (n: number): string => n.toString(16).padStart(64, '0');

class Memory implements FirstSeenStore {
  state: FirstSeenState = EMPTY_FIRST_SEEN;
  failRead = false;
  failWrite = false;
  writes = 0;
  async read(): Promise<FirstSeenState> {
    if (this.failRead) throw new Error('unreadable');
    return structuredClone(this.state);
  }

  async write(state: FirstSeenState): Promise<void> {
    if (this.failWrite) throw new Error('unwritable');
    this.writes += 1;
    this.state = structuredClone(state);
  }
}

test('the first look is recorded and every later look returns it, writing nothing more', async () => {
  const store = new Memory();
  const ledger = new FirstSeenLedger(store);
  expect(await ledger.observe(key(1), NOW)).toBe(NOW);
  expect(await ledger.observe(key(1), NOW + 5 * DAY)).toBe(NOW);
  expect(store.writes).toBe(1);
  expect(FirstSeenStateSchema.safeParse(store.state).success).toBe(true);
});

test('a different key is its own first look', async () => {
  const ledger = new FirstSeenLedger(new Memory());
  await ledger.observe(key(1), NOW);
  expect(await ledger.observe(key(2), NOW + DAY)).toBe(NOW + DAY);
});

test('a first look in the future (the clock moved back) is replaced by now', async () => {
  const store = new Memory();
  const ledger = new FirstSeenLedger(store);
  await ledger.observe(key(1), NOW + 9 * DAY);
  expect(await ledger.observe(key(1), NOW)).toBe(NOW);
});

test('looks taken at once are all kept', async () => {
  const store = new Memory();
  const ledger = new FirstSeenLedger(store);
  await Promise.all([1, 2, 3, 4].map(n => ledger.observe(key(n), NOW + n)));
  expect(Object.keys(store.state.seen)).toHaveLength(4);
});

test('a file that cannot be read or written never throws: the item is first seen now', async () => {
  const store = new Memory();
  const ledger = new FirstSeenLedger(store);
  store.failRead = true;
  expect(await ledger.observe(key(1), NOW)).toBe(NOW);
  store.failRead = false;
  store.failWrite = true;
  expect(await ledger.observe(key(1), NOW + DAY)).toBe(NOW + DAY);
  // and the ledger still works afterwards
  store.failWrite = false;
  expect(await ledger.observe(key(1), NOW + 2 * DAY)).toBe(NOW + 2 * DAY);
});

test('pruning drops what is older than 90 days and, past the cap, the oldest first', () => {
  const old = key(1);
  const kept = key(2);
  const state: FirstSeenState = {
    ...EMPTY_FIRST_SEEN,
    seen: { [old]: NOW - FIRST_SEEN_KEEP_MS - 1, [kept]: NOW - FIRST_SEEN_KEEP_MS },
  };
  expect(Object.keys(pruned(state, NOW).seen)).toEqual([kept]);
  const crowd: Record<string, number> = {};
  for (let n = 0; n < FIRST_SEEN_MOST + 10; n += 1) crowd[key(n + 10)] = NOW - n * 1_000;
  const bounded = pruned({ ...EMPTY_FIRST_SEEN, seen: crowd }, NOW);
  expect(Object.keys(bounded.seen)).toHaveLength(FIRST_SEEN_MOST);
  expect(bounded.seen[key(10)]).toBe(NOW);
  expect(bounded.seen[key(FIRST_SEEN_MOST + 10)]).toBeUndefined();
});
