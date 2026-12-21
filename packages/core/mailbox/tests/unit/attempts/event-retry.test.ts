import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { EventRetry } from '../../../daemon/lib/attempts/event-retry.ts';
import { flush } from './support.ts';

test('retries in arrival order with capped backoff, one warning, and a reset after success', async () => {
  const clock = fixedClock();
  let failing = true;
  const calls: (number | string)[] = [];
  const queue = new EventRetry(
    clock,
    () => {
      calls.push('warn');
    },
    async () => {},
  );
  queue.enqueue(async retrying => {
    calls.push(clock.nowMs());
    if (failing) throw new Error('disk full');
    calls.push(String(retrying));
  });
  queue.enqueue(async () => {
    calls.push('second');
  });
  await flush();
  const start = clock.nowMs();
  for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
    await clock.advance(delay - 1);
    await flush();
    const before = calls.length;
    await clock.advance(1);
    await flush();
    expect(calls.length).toBe(before + 1);
  }
  expect(calls.filter(item => item === 'warn')).toHaveLength(1);
  expect(calls).not.toContain('second');
  failing = false;
  await clock.advance(30_000);
  await flush();
  expect(calls.slice(-2)).toEqual(['true', 'second']);
  expect(clock.nowMs()).toBe(start + 121_000);
  let attempts = 0;
  queue.enqueue(async () => {
    if (++attempts === 1) throw new Error('again');
  });
  await flush();
  await clock.advance(1_000);
  await flush();
  expect(attempts).toBe(2);
  queue.dispose();
});

test('a full queue retains 200 events, recovers overflow, and owns recovery failures and a throwing logger', async () => {
  const clock = fixedClock();
  let failing = true;
  let calls = 0;
  let recoveries = 0;
  const queue = new EventRetry(
    clock,
    () => {
      throw new Error('logger down');
    },
    async () => {
      recoveries += 1;
      if (recoveries === 1) throw new Error('recovery write failed');
    },
  );
  for (let n = 0; n < 205; n += 1)
    queue.enqueue(async () => {
      if (failing) throw new Error('disk full');
      calls += 1;
    });
  await flush();
  failing = false;
  await clock.advance(1_000);
  await flush();
  expect(calls).toBe(200);
  expect(recoveries).toBe(1);
  await clock.advance(1_000);
  await flush();
  expect(recoveries).toBe(2);
  queue.dispose();
});

test('disposing while an event is pending cancels retry and ignores future events', async () => {
  const clock = fixedClock();
  let calls = 0;
  const queue = new EventRetry(
    clock,
    () => {},
    async () => {},
  );
  queue.enqueue(async () => {
    calls += 1;
    throw new Error('write failed');
  });
  await flush();
  queue.dispose();
  queue.enqueue(async () => {
    calls += 1;
  });
  await clock.advance(60_000);
  await flush();
  expect(calls).toBe(1);
});

test('disposing during an awaited event owns a later rejection without rearming', async () => {
  const clock = fixedClock();
  let reject!: (error: Error) => void;
  let warnings = 0;
  const queue = new EventRetry(
    clock,
    () => {
      warnings += 1;
    },
    async () => {},
  );
  queue.enqueue(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  queue.dispose();
  reject(new Error('write failed'));
  await flush();
  await clock.advance(60_000);
  await flush();
  expect(warnings).toBe(0);
});

test('a new event arriving during the empty-queue callback is also drained', async () => {
  const clock = fixedClock();
  const calls: string[] = [];
  let added = false;
  const queue = new EventRetry(
    clock,
    () => {},
    async () => {},
    async () => {
      calls.push('empty');
      if (!added) {
        added = true;
        queue.enqueue(async () => {
          calls.push('second');
        });
      }
    },
  );
  queue.enqueue(async () => {
    calls.push('first');
  });
  await flush();
  expect(calls).toEqual(['first', 'empty', 'second', 'empty']);
  expect(queue.hasPending(false)).toBe(false);
  queue.dispose();
});
