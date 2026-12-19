/**
 * Round 1 of PR 2767 (the recovery signal). A device that comes back online, or a feed that reopens, tells the client to
 * ask again NOW (`retryNow`). The signal must not be lost while another read is in flight, and a burst of signals must
 * not become a burst of requests that ignores the backoff.
 */
import { describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { CORE, FakeTransport, inventoryOf, json } from './fixtures.ts';

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const until = async (condition: () => boolean, what: string, limit = 1_000): Promise<void> => {
  const deadline = Date.now() + limit;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`waited ${limit} ms for ${what}`);
    await wait(2);
  }
};

/** A daemon whose plugin list read is decided by the test, one read at a time (`script` runs per read, in order). */
function scripted(script: readonly ('fail' | 'ok' | 'hold')[]) {
  const held: ((how: 'fail' | 'ok') => void)[] = [];
  let reads = 0;
  const transport = new FakeTransport(request => {
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (request.path !== '/v1/plugins') return json({}, 404);
    const how = script[Math.min(reads, script.length - 1)] ?? 'fail';
    reads += 1;
    const answer = (what: 'fail' | 'ok') => {
      if (what === 'fail') throw new Error('the carrier dropped');
      return json(inventoryOf(CORE));
    };
    if (how === 'hold')
      return new Promise((resolve, reject) =>
        held.push(what => {
          try {
            resolve(answer(what));
          } catch (error) {
            reject(error);
          }
        }),
      );
    return answer(how);
  });
  return { transport, held, reads: () => reads };
}

describe('a recovery signal while a read is in flight', () => {
  test('is not lost: ONE is answered when the read settles (red on base: the client waits on its 60 s timer)', async () => {
    const daemon = scripted(['fail', 'hold', 'fail']);
    const client = new DaemonClient({ transport: daemon.transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    expect(daemon.reads()).toBe(1);
    void client.refresh(); // a read is now in flight (held)
    await until(() => daemon.held.length === 1, 'the held read');
    client.retryNow();
    client.retryNow(); // however many arrive, one is remembered
    client.retryNow();
    daemon.held[0]?.('fail');
    await until(() => daemon.reads() === 3, 'the second inventory request, started at once');
    await wait(60);
    expect(daemon.reads()).toBe(3); // and one only: the latch was consumed, not repeated
    client.stop();
  });

  test('is dropped when the read that was in flight answers: the list is readable, nothing to ask again', async () => {
    const daemon = scripted(['fail', 'hold', 'fail']);
    const client = new DaemonClient({ transport: daemon.transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    void client.refresh();
    await until(() => daemon.held.length === 1, 'the held read');
    client.retryNow();
    daemon.held[0]?.('ok');
    await until(() => client.inventory?.kind === 'read', 'the answered read');
    await wait(60);
    expect(daemon.reads()).toBe(2);
    client.stop();
  });

  test('a successful read clears the pending retry: nothing is asked again after it', async () => {
    const daemon = scripted(['fail', 'hold', 'fail']);
    const client = new DaemonClient({
      transport: daemon.transport,
      surfaces: CORE,
      rereadAfterMs: [120],
      random: () => 0.99,
    });
    await client.start(); // unreadable, a re-read is pending in about 120 ms
    void client.refresh();
    await until(() => daemon.held.length === 1, 'the held read');
    daemon.held[0]?.('ok');
    await until(() => client.inventory?.kind === 'read', 'the answered read');
    await wait(300);
    expect(daemon.reads()).toBe(2);
    client.stop();
  });

  test('during a read that a signal started, a further signal is the same news (not another request)', async () => {
    const daemon = scripted(['fail', 'hold', 'fail']);
    const client = new DaemonClient({ transport: daemon.transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    client.retryNow(); // starts the immediate retry (held)
    await until(() => daemon.held.length === 1, 'the held retry');
    client.retryNow();
    client.retryNow();
    daemon.held[0]?.('fail');
    await wait(60);
    expect(daemon.reads()).toBe(2);
    client.stop();
  });
});

describe('repeated recovery signals respect the backoff', () => {
  test('four signals a few ms apart give ONE immediate retry, not four requests (red on base: 5 reads in ~20 ms)', async () => {
    const daemon = scripted(['fail']);
    const client = new DaemonClient({ transport: daemon.transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    expect(daemon.reads()).toBe(1);
    for (let signal = 0; signal < 4; signal += 1) {
      client.retryNow();
      await wait(5);
    }
    await wait(30);
    expect(daemon.reads()).toBe(2); // the first start, and ONE immediate retry; the rest waits out the step
    client.stop();
  });

  test('a failed immediate retry waits out the same step again, and the next step has its own immediate retry', async () => {
    const daemon = scripted(['fail']);
    const client = new DaemonClient({
      transport: daemon.transport,
      surfaces: CORE,
      rereadAfterMs: [150, 60_000],
      random: () => 0.999,
    });
    await client.start();
    client.retryNow(); // the step-0 immediate retry
    await until(() => daemon.reads() === 2, 'the immediate retry');
    client.retryNow(); // same step: no second one
    await wait(30);
    expect(daemon.reads()).toBe(2);
    await until(() => daemon.reads() === 3, 'the timer read at the end of the same step', 600);
    client.retryNow(); // the timer's read moved to the next step: it has an immediate retry again
    await until(() => daemon.reads() === 4, 'the next step immediate retry');
    client.stop();
  });

  test('a readable list and a stopped client are left alone', async () => {
    const daemon = scripted(['ok']);
    const client = new DaemonClient({ transport: daemon.transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    client.retryNow();
    await wait(30);
    expect(daemon.reads()).toBe(1);
    client.stop();
    client.retryNow();
    await wait(30);
    expect(daemon.reads()).toBe(1);
  });
});
