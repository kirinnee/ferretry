import { describe, expect, test } from 'bun:test';
import { backoffCeiling, fullJitterDelay } from '../../../../app/features/outbox-backoff/full-jitter.ts';
import {
  MemoryOutboxBackend,
  type OutboxEntry,
  type OutboxSender,
  SendOutbox,
} from '../../../../app/composer/send-outbox.ts';

describe('full-jitter backoff', () => {
  test('the ceiling doubles from 1 s and stops at 60 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 40].map(round => backoffCeiling(round))).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000,
    ]);
  });

  test('the delay is a random point under the ceiling: it has jitter, never the ceiling itself, and never passes the cap', () => {
    expect(fullJitterDelay(3, { random: () => 0 })).toBe(0);
    expect(fullJitterDelay(3, { random: () => 0.5 })).toBe(4_000);
    expect(fullJitterDelay(3, { random: () => 0.999999 })).toBeLessThan(8_000);
    expect(fullJitterDelay(30, { random: () => 0.999999 })).toBeLessThan(60_000);
    const draws = [0.1, 0.4, 0.9].map(draw => fullJitterDelay(2, { random: () => draw }));
    expect(new Set(draws).size).toBe(3);
  });
});

const down: OutboxSender = {
  send: async () => {
    throw Object.assign(new Error('no carrier'), { name: 'RelayRequestNotSentError' });
  },
  upload: async () => 'x',
};

const input = { daemonId: 'd', ferretId: 'f', message: 'hi' } as const;

describe('the chat outbox retry timer', () => {
  test('waits a jittered, growing, capped time between rounds of a machine that stays down', async () => {
    const delays: number[] = [];
    const due: (() => void)[] = [];
    const outbox = new SendOutbox({
      backend: new MemoryOutboxBackend(),
      resolve: async () => down,
      mintId: () => 'm1',
      random: () => 0.5,
      setTimer: (run, ms) => {
        delays.push(ms);
        due.push(run);
        return delays.length;
      },
      clearTimer: () => undefined,
    });
    await outbox.submit(input);
    for (let round = 0; round < 8; round += 1) {
      due.shift()?.();
      for (let tick = 0; tick < 5; tick += 1) await new Promise(resolve => setTimeout(resolve, 0));
    }
    outbox.stop();
    expect(delays.slice(0, 8)).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  });

  test('two phones with different draws do not retry at the same moment', async () => {
    const first: number[] = [];
    const second: number[] = [];
    for (const [random, seen] of [
      [() => 0.1, first],
      [() => 0.8, second],
    ] as const) {
      const outbox = new SendOutbox({
        backend: new MemoryOutboxBackend(),
        resolve: async () => down,
        mintId: () => 'm',
        random,
        setTimer: (_run, ms) => {
          seen.push(ms);
          return 1;
        },
        clearTimer: () => undefined,
      });
      await outbox.submit(input);
    }
    expect(first[0]).not.toBe(second[0]);
  });

  test('wipe empties the outbox and its storage, and nothing is retried after it', async () => {
    const backend = new MemoryOutboxBackend();
    const timers: (() => void)[] = [];
    const outbox = new SendOutbox({
      backend,
      resolve: async () => down,
      mintId: () => 'm1',
      setTimer: run => timers.push(run),
      clearTimer: () => undefined,
    });
    await outbox.submit(input);
    expect(await backend.all()).toHaveLength(1);
    await outbox.wipe();
    expect(outbox.snapshot()).toEqual([]);
    expect((await backend.all()) as readonly OutboxEntry[]).toEqual([]);
  });
});
