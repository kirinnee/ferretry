import { expect, test } from 'bun:test';
import { OfflineCache } from '../../daemon/lib/offline-cache.ts';
import { TEST_FRESH_MS } from '../../daemon/lib/outage.ts';

test('the key lane reads only the warmed verdict, for less than thirty seconds, without probing', async () => {
  let now = 1_000;
  let calls = 0;
  let offline = true;
  const cache = new OfflineCache({
    offlineNow: async () => {
      calls++;
      return offline;
    },
    nowMs: () => now,
  });
  expect(cache.offlineCached()).toBe(false);
  expect(calls).toBe(0);
  expect(await cache.offlineNow()).toBe(true);
  now += TEST_FRESH_MS - 1;
  expect(cache.offlineCached()).toBe(true);
  expect(calls).toBe(1);
  now++;
  expect(cache.offlineCached()).toBe(false);
  expect(calls).toBe(1);
  offline = false;
  expect(await cache.offlineNow()).toBe(false);
  expect(cache.offlineCached()).toBe(false);
  expect(calls).toBe(2);
});
test('a six-second unknown probe completes before the two-second key budget starts', async () => {
  let now = 0;
  let fail = false;
  const cache = new OfflineCache({
    offlineNow: async () => {
      now += 6_000;
      if (fail) throw Error('unknown');
      return true;
    },
    nowMs: () => now,
  });
  await cache.offlineNow();
  expect(cache.offlineCached()).toBe(true);
  fail = true;
  expect(await cache.offlineNow()).toBe(false);
  const keyStarted = now;
  expect(cache.offlineCached()).toBe(false);
  expect(now - keyStarted).toBe(0);
});
