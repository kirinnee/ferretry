import { expect, test } from 'bun:test';
import { PublicWebBusyError } from '../../../contract/ports/public-web.ts';
import { PublicWebAdmission } from '../../../host/public-web/lib/admission.ts';
import { publicWeb } from '../../../host/public-web/lib/get.ts';
import { fixedClock } from '../../../testing/clock.ts';
import type { PublicWebIO } from '../../../host/public-web/lib/ports.ts';

const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

test('four permits, sixteen waiters, no extra work; queued aborts are removed and release is idempotent', async () => {
  const gate = new PublicWebAdmission();
  const active = await Promise.all(Array.from({ length: 4 }, () => gate.acquire(new AbortController().signal)));
  const waiting = Array.from({ length: 16 }, () => new AbortController());
  const held = waiting.map(controller =>
    gate.acquire(controller.signal).then(
      release => release,
      () => undefined,
    ),
  );
  await expect(gate.acquire(new AbortController().signal)).rejects.toThrow();
  const already = new AbortController();
  already.abort();
  await expect(gate.acquire(already.signal)).rejects.toThrow();
  waiting[0]?.abort();
  active[0]?.();
  active[0]?.();
  for (const controller of waiting.slice(2)) controller.abort();
  const releases = await Promise.all(held);
  releases[1]?.();
  for (const release of active.slice(1)) release();
  for (const release of await Promise.all(Array.from({ length: 4 }, () => gate.acquire(new AbortController().signal))))
    release();
});

test('100 reads with physically stalled DNS keep only four lookups alive after caller deadlines; all slots recover', async () => {
  const clock = fixedClock();
  let lookups = 0,
    alive = 0,
    peak = 0,
    stalled = true;
  const finish: (() => void)[] = [];
  const io: PublicWebIO = {
    clock,
    resolve: async () => {
      lookups++;
      alive++;
      peak = Math.max(peak, alive);
      try {
        if (stalled) await new Promise<void>(resolve => finish.push(resolve));
        return ['1.1.1.1'];
      } finally {
        alive--;
      }
    },
    exchange: async () => ({
      status: 200,
      headers: [],
      headerBytes: 20,
      body: (async function* () {
        yield new Uint8Array([1]);
      })(),
      close: () => undefined,
    }),
    decode: (_encoding, body) => body,
  };
  const port = publicWeb(io),
    limits = { maxBytes: 100, maxHeaderBytes: 100, timeoutMs: 100 };
  const requests = Array.from({ length: 100 }, () =>
    port.get('https://host.example/', limits).then(
      () => 'ok',
      error => `${error instanceof PublicWebBusyError ? 'busy: ' : ''}${(error as Error).message}`,
    ),
  );
  await tick();
  expect(lookups).toBe(4);
  expect(peak).toBe(4);
  await clock.advance(101);
  const results = await Promise.all(requests);
  expect(results.filter(text => text.includes('too many reads'))).toHaveLength(80);
  // Only what found no room says so by its kind: a read that ran out of time is no such case.
  expect(results.filter(text => text.startsWith('busy: '))).toHaveLength(80);
  expect(alive).toBe(4); // A caller timeout did not release physically stalled DNS work.
  const queued = Array.from({ length: 16 }, () => port.get('https://host.example/', limits).catch(() => undefined));
  await tick();
  expect(lookups).toBe(4);
  await clock.advance(101);
  await Promise.all(queued);
  stalled = false;
  for (const done of finish) done();
  await tick();
  expect(alive).toBe(0);
  await Promise.all(Array.from({ length: 4 }, () => port.get('https://host.example/', limits)));
  expect(peak).toBe(4);
  expect(clock.pending()).toBe(0);
});

test('errors in 100 concurrent reads return every permit and leave no deadline timer behind', async () => {
  const clock = fixedClock();
  let fail = true;
  const io: PublicWebIO = {
    clock,
    resolve: async () => ['1.1.1.1'],
    exchange: async () => {
      if (fail) throw new Error('fixture transport error');
      return {
        status: 200,
        headers: [],
        headerBytes: 20,
        body: (async function* () {
          yield new Uint8Array([1]);
        })(),
        close: () => undefined,
      };
    },
    decode: (_encoding, body) => body,
  };
  const port = publicWeb(io),
    limits = { maxBytes: 100, maxHeaderBytes: 100, timeoutMs: 100 };
  const errors = await Promise.all(
    Array.from({ length: 100 }, () => port.get('https://host.example/', limits).catch(error => error)),
  );
  expect(errors.every(error => error instanceof Error)).toBe(true);
  fail = false;
  await Promise.all(Array.from({ length: 4 }, () => port.get('https://host.example/', limits)));
  expect(clock.pending()).toBe(0);
});
