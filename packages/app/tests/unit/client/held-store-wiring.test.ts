/**
 * THE SHELL CLIENT HANDS EACH PACKAGE A GUARDED VIEW OF THE DEVICE STORE AND THE ROUTES IT MAY HOLD there: only a route
 * its manifest marks `keep: true` that passes the one rule (`held-routes.ts`). The guard is real, not advisory: a direct
 * `get`/`put`/`drop` for a read of any other route is refused. Without a store nothing is handed, so everything stays
 * in memory.
 */
import { describe, expect, test } from 'bun:test';
import type { HeldStore } from '@ferretry/kernel/manifest';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

/** What the store was asked, so a test sees what got through the guard. */
function recording() {
  const calls: string[] = [];
  const store: HeldStore = {
    get: async key => {
      calls.push(`get ${key}`);
      return { etag: '"e"', body: 'held', savedAt: 1 };
    },
    put: async key => {
      calls.push(`put ${key}`);
    },
    drop: async key => {
      calls.push(`drop ${key}`);
    },
    wipe: async () => {
      calls.push('wipe');
    },
  };
  return { calls, store };
}

const readOf = (route: string): string => JSON.stringify([route, [], [], []]);

function compiled() {
  const entry = surface('conversation');
  (entry.manifest as unknown as { actions: { routes: unknown[] } }).actions.routes = [
    { key: 'GET /v1/ferrets', keep: true },
    { key: 'GET /v1/secrets', keep: true },
    { key: 'GET /v1/agenda/open', keep: true, noStore: true },
    { key: 'POST /v1/ferrets', keep: true },
    { key: 'GET /v1/ferrets/:ferretId/sends' },
  ];
  return [...CORE, entry] as const;
}

async function started(heldStore?: HeldStore) {
  const surfaces = compiled();
  const transport = new FakeTransport(request =>
    request.path === '/v1/plugins' ? json(inventoryOf(surfaces)) : json({ protocol: 1, version: '5.0.0' }),
  );
  const client = new DaemonClient({ transport, surfaces, ...(heldStore === undefined ? {} : { heldStore }) });
  await client.start();
  return client.forPackage('conversation');
}

describe("the client's held store", () => {
  test('answers keeps() for exactly the routes that may be held', async () => {
    const forPackage = await started(recording().store);
    expect(forPackage.heldStore).toBeDefined();
    expect(forPackage.keeps?.('GET /v1/ferrets')).toBe(true);
    expect(forPackage.keeps?.('GET /v1/secrets')).toBe(false);
    expect(forPackage.keeps?.('GET /v1/agenda/open')).toBe(false);
    expect(forPackage.keeps?.('POST /v1/ferrets')).toBe(false);
    expect(forPackage.keeps?.('GET /v1/ferrets/:ferretId/sends')).toBe(false);
    expect(forPackage.keeps?.('GET /v1/never-declared')).toBe(false);
  });

  test('a read of a kept route reaches the store', async () => {
    const { calls, store } = recording();
    const held = (await started(store)).heldStore;
    const key = readOf('GET /v1/ferrets');
    expect(await held?.get(key)).toEqual({ etag: '"e"', body: 'held', savedAt: 1 });
    await held?.put(key, { etag: '"e"', body: 'x' });
    await held?.drop(key);
    expect(calls).toEqual([`get ${key}`, `put ${key}`, `drop ${key}`]);
  });

  test('a direct get, put or drop of a read that is not kept is refused: the store never hears of it', async () => {
    const { calls, store } = recording();
    const held = (await started(store)).heldStore;
    for (const route of [
      'GET /v1/secrets',
      'GET /v1/agenda/open',
      'POST /v1/ferrets',
      'GET /v1/ferrets/:ferretId/sends',
      'GET /v1/never-declared',
    ]) {
      const key = readOf(route);
      expect(await held?.get(key)).toBeUndefined();
      await held?.put(key, { etag: '"e"', body: 'smuggled' });
      await held?.drop(key);
    }
    expect(await held?.get('not a read key')).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('a package cannot wipe the daemon store through its view', async () => {
    const { calls, store } = recording();
    await (await started(store)).heldStore?.wipe();
    expect(calls).toEqual([]);
  });

  test('hands nothing without a store', async () => {
    const forPackage = await started();
    expect(forPackage.heldStore).toBeUndefined();
    expect(forPackage.keeps).toBeUndefined();
  });
});
