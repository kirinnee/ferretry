/**
 * D4b of the bad-network plan: the app's own reads on a slow link. A re-read after a failure waits a random part of its
 * backoff step, asks at once when the device comes back online or the feed reopens, and in the link mode a bootstrap
 * read (and a machine read) gets three times as long, never more than 60 s.
 */
import { describe, expect, test } from 'bun:test';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { fullJitter, JITTER_FLOOR_MS, PATIENCE_CEILING_MS, patient } from '../../../src/client/link-patience.ts';
import { MACHINE_READ_DEADLINE_MS, withDeadline } from '../../../src/client/machine-deadline.ts';
import { CORE, FakeTransport, inventoryOf, json } from './fixtures.ts';

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const until = async (condition: () => boolean, what: string, limit = 2_000): Promise<void> => {
  const deadline = Date.now() + limit;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`waited ${limit} ms for ${what}`);
    await wait(2);
  }
};

/** A daemon whose plugin list fails `failures` times and then answers. */
function flaky(failures: number) {
  let failed = 0;
  return new FakeTransport(request => {
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (request.path !== '/v1/plugins') return json({}, 404);
    if (failed < failures) {
      failed += 1;
      throw new Error('the carrier dropped');
    }
    return json(inventoryOf(CORE));
  });
}
const pluginReads = (transport: FakeTransport): number =>
  transport.requests.filter(request => request.path === '/v1/plugins').length;

describe('jitter and patience are two small pure rules', () => {
  test('a jittered wait is spread over the step, floored, and never above the step', () => {
    expect(fullJitter(30_000, () => 0)).toBe(JITTER_FLOOR_MS);
    expect(fullJitter(30_000, () => 0.5)).toBe(Math.floor(JITTER_FLOOR_MS + 0.5 * (30_000 - JITTER_FLOOR_MS)));
    for (const draw of [0, 0.25, 0.999999]) {
      const wait = fullJitter(8_000, () => draw);
      expect(wait).toBeGreaterThanOrEqual(JITTER_FLOOR_MS);
      expect(wait).toBeLessThanOrEqual(8_000);
    }
    expect(fullJitter(100, () => 0.9)).toBe(100); // a step under the floor is left as it is
  });

  test('the draws differ across a ladder (it is a spread, not a constant)', () => {
    const waits = new Set([0.1, 0.4, 0.9].map(draw => fullJitter(15_000, () => draw)));
    expect(waits.size).toBe(3);
  });

  test('patience triples a deadline on a slow link, capped at 60 s, and leaves a normal link alone', () => {
    expect(patient(15_000, false)).toBe(15_000);
    expect(patient(15_000, true)).toBe(45_000);
    expect(patient(MACHINE_READ_DEADLINE_MS, true)).toBe(PATIENCE_CEILING_MS);
    expect(patient(40_000, true)).toBe(PATIENCE_CEILING_MS);
    expect(patient(90_000, true)).toBe(90_000); // never SHORTER than it was
    expect(PATIENCE_CEILING_MS).toBe(60_000);
  });
});

describe('the re-read backoff', () => {
  test('waits a random part of its step (red on base: the whole 2 s)', async () => {
    const transport = flaky(1);
    const client = new DaemonClient({ transport, surfaces: CORE, rereadAfterMs: [2_000], random: () => 0 });
    await client.start();
    expect(client.inventory?.kind).toBe('unreadable');
    await until(() => client.inventory?.kind === 'read', 'the jittered re-read', 1_200);
    expect(pluginReads(transport)).toBe(2);
    client.stop();
  });
});

describe('an unreadable list is asked again at once', () => {
  test('when the device comes back online (retryNow), not after the rest of the backoff', async () => {
    const transport = flaky(1);
    const client = new DaemonClient({ transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    expect(client.inventory?.kind).toBe('unreadable');
    client.retryNow();
    await until(() => client.inventory?.kind === 'read', 'the immediate re-read', 500);
    expect(pluginReads(transport)).toBe(2);
    client.stop();
  });

  test('when the feed reopens', async () => {
    const transport = flaky(1);
    const client = new DaemonClient({ transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    client.forPackage('kernel').subscribe({ name: 'kernel.plugins-changed' } as never, () => {});
    transport.openFeed();
    await until(() => client.inventory?.kind === 'read', 'the re-read on feed reopen', 500);
    client.stop();
  });

  test('a readable list, a read in flight and a stopped client are left alone', async () => {
    const transport = flaky(0);
    const client = new DaemonClient({ transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    client.retryNow();
    client.retryNow();
    await wait(30);
    expect(pluginReads(transport)).toBe(1);
    client.stop();
    const down = flaky(1);
    const stopped = new DaemonClient({ transport: down, surfaces: CORE, rereadAfterMs: [60_000] });
    await stopped.start();
    stopped.stop();
    stopped.retryNow();
    await wait(30);
    expect(pluginReads(down)).toBe(1);
  });
});

describe('the bootstrap deadline in the link mode', () => {
  const hung = () =>
    new FakeTransport(
      request =>
        new Promise((_, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );

  test('a normal link gives up at the deadline', async () => {
    const client = new DaemonClient({
      transport: hung(),
      surfaces: CORE,
      bootstrapDeadlineMs: 60,
      rereadAfterMs: [],
      slowLink: () => false,
    });
    await client.start();
    expect(client.inventory?.kind).toBe('unreadable');
    client.stop();
  });

  test('a slow link waits three times as long (red on base: gives up at 60 ms)', async () => {
    const client = new DaemonClient({
      transport: hung(),
      surfaces: CORE,
      bootstrapDeadlineMs: 60,
      rereadAfterMs: [],
      slowLink: () => true,
    });
    let settled = false;
    void client.start().then(() => (settled = true));
    await wait(220);
    expect(settled).toBe(false); // two reads of 60 ms (plugin list, health) are over by 120 ms; two of 180 ms are not
    await until(() => settled, 'the tripled deadline', 1_000);
    expect(client.inventory?.kind).toBe('unreadable');
    client.stop();
  });
});

describe('the machine read deadline', () => {
  test('is the explicit one when given, and the default is the 20 s one on a normal link', async () => {
    const delays: number[] = [];
    const schedule = (_run: () => void, delay: number) => {
      delays.push(delay);
      return () => undefined;
    };
    await withDeadline(Promise.resolve(1), undefined, schedule);
    await withDeadline(Promise.resolve(1), 5_000, schedule);
    expect(delays).toEqual([MACHINE_READ_DEADLINE_MS, 5_000]);
  });

  test('is three times as long, at most 60 s, while the link mode is saver (red on base: 20 s)', async () => {
    const delays: number[] = [];
    const schedule = (_run: () => void, delay: number) => {
      delays.push(delay);
      return () => undefined;
    };
    const withdraw = publishLinkMode({ linkMode: () => 'saver', subscribe: () => () => undefined });
    try {
      await withDeadline(Promise.resolve(1), undefined, schedule);
    } finally {
      withdraw();
    }
    await withDeadline(Promise.resolve(1), undefined, schedule);
    expect(delays).toEqual([PATIENCE_CEILING_MS, MACHINE_READ_DEADLINE_MS]);
  });
});
