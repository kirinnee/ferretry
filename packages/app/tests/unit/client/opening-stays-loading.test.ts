import { describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import type { TransportAnswer } from '../../../src/client/transport.ts';
import { holdPageTime } from '../../support/page-time.ts';
import { CORE, FakeTransport, inventoryOf, json } from './fixtures.ts';

const { wait, until } = holdPageTime();

/** A machine whose plugin list is answered by `list`, told which ask it is (1 is the first). */
function opened(list: (ask: number) => TransportAnswer | Promise<TransportAnswer>) {
  let asks = 0;
  const transport = new FakeTransport(request => {
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (request.path !== '/v1/plugins') return json({}, 404);
    asks += 1;
    return list(asks);
  });
  // A slow link's deadline (60 s), so an ask that never answers does not end inside the test.
  const client = new DaemonClient({ transport, surfaces: CORE, linkClass: () => 'B' });
  /** Every verdict the app was told, in order. */
  const told: (string | undefined)[] = [];
  client.onChange(() => told.push(client.inventory?.kind));
  void client.start();
  return { client, told, asks: () => asks };
}
const dropped = (): never => {
  throw new Error('the session closed');
};

describe('a plugin list that fails on the way while the app opens', () => {
  test('stays loading and is asked again at once: a session that closed as the page opened is never told as an error', async () => {
    const { client, told, asks } = opened(ask => (ask === 1 ? dropped() : json(inventoryOf(CORE))));
    await until(() => client.inventory !== undefined, 'the plugin list', 50);
    expect(told).toEqual(['read']);
    expect(asks()).toBe(2);
    client.stop();
  });

  test('is told as unreadable after 10 seconds, with a few asks in between, and then asked at the slow pace', async () => {
    const { client, told, asks } = opened(dropped);
    await wait(9_950);
    expect(told).toEqual([]);
    expect(asks()).toBeLessThanOrEqual(9);
    await wait(100);
    expect(client.inventory).toMatchObject({ kind: 'unreadable', cause: 'the session closed' });
    expect(told).toEqual(['unreadable']);
    client.stop();
  });

  test('is told on time while the next ask still waits for its answer', async () => {
    const { client, told } = opened(ask => (ask === 1 ? dropped() : new Promise(() => undefined)));
    await wait(10_050);
    expect(told).toEqual(['unreadable']);
    client.stop();
  });

  test('what the machine answers is told at once', async () => {
    const { client, told } = opened(() => json({ error: 'busy', code: 'busy' }, 503));
    await wait(20);
    expect(told).toEqual(['unreadable']);
    client.stop();
  });

  test('a stopped client tells nothing and asks nothing more', async () => {
    const { client, told, asks } = opened(dropped);
    await wait(100);
    client.stop();
    const before = asks();
    await wait(11_000);
    expect(told).toEqual([]);
    expect(asks()).toBe(before);
  });
});
