/** Blind since the daemon started (no look was ever good): one blind time is ONE item, however many looks fail after it. */
import { expect, test } from 'bun:test';
import type { BlindItem } from '../../daemon/lib/rounds/money-blind.ts';
import { LoopsStoreError } from '../../daemon/lib/store.ts';
import { moneyWorld } from '../support/money-world.ts';

test('one table that cannot be read from the start, the others can: one item in ten minutes', async () => {
  const w = await moneyWorld();
  const items: BlindItem[] = [];
  (w.deps as unknown as { raise: (item: BlindItem) => Promise<void> }).raise = async item => void items.push(item);
  await w.add('builder', 0.5);
  w.store.heldRuns = async () => {
    throw new LoopsStoreError({ kind: 'failed', message: 'database disk image is malformed' });
  };
  for (let beat = 0; beat < 40; beat += 1) {
    w.r.fakes.advance(15_000);
    await w.money.tick();
  }
  expect(w.stopped).toContain('builder');
  expect([...new Set(items.map(item => item.key))]).toHaveLength(1);
  expect(items).toHaveLength(1);
});
