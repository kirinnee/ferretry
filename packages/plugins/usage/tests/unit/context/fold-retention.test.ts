import { expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';
import { CATALOG, usage } from '../../support/context-fixtures.ts';

const id = 'invented-retention' as FerretId;
const budget = () => ({ bytes: 1_000, deadline: 1 });

test('purge during a stalled cached read refuses its old money', async () => {
  // Arrange: a priced prefix has reached an incomplete next record.
  const fold = emptyFold();
  Object.assign(fold, { offset: 100, size: 200, file: 'invented' });
  Object.assign(fold.totals, { calls: 1, costMicros: 42 });
  let standing: 'present' | 'gone' = 'present';
  let block = false;
  let calls = 0;
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const reads = new FoldReads({
    standing: async () => standing,
    events: async () => {
      calls += 1;
      return ok({ v: 1, from: 100, end: 100, size: 200, file: 'invented', spendFromOffset: 0, events: [] });
    },
    store: {
      read: async () => {
        if (block) {
          entered.resolve();
          await released.promise;
        }
        return structuredClone(fold);
      },
      write: async () => undefined,
    },
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  expect((await reads.read(id, CATALOG, false, budget())).stalled).toBe(true);
  block = true;
  const pending = reads.read(id, CATALOG, false, budget());
  await entered.promise;
  // Act: committed deletion lands while the cache read is in flight.
  standing = 'gone';
  released.resolve();
  const result = await pending;
  // Assert: no stale financial figures escape through the backoff shortcut.
  expect(result).toMatchObject({ status: 'unreadable', unavailable: true });
  expect(result.fold.totals).toMatchObject({ calls: 0, costMicros: 0 });
  expect(calls).toBe(1);
});

test('all callers joining an in-flight fold refuse its money after committed purge', async () => {
  let standing: 'present' | 'gone' = 'present';
  let calls = 0;
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const reads = new FoldReads({
    standing: async () => standing,
    events: async () => {
      calls += 1;
      entered.resolve();
      await released.promise;
      return ok({ v: 1, from: 0, end: 100, size: 100, file: 'invented', spendFromOffset: 0, events: [usage(1)] });
    },
    store: { read: async () => undefined, write: async () => undefined },
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  const first = reads.read(id, CATALOG, false, budget());
  await entered.promise;
  const joined = reads.read(id, CATALOG, false, budget());
  // Let the second caller pass its initial standing check and join.
  await Promise.resolve();
  standing = 'gone';
  released.resolve();
  for (const result of await Promise.all([first, joined])) {
    expect(result).toMatchObject({ status: 'unreadable', unavailable: true });
    expect(result.fold.totals).toMatchObject({ calls: 0, costMicros: 0 });
  }
  expect(calls).toBe(1);
});
