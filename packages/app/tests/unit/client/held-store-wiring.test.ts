/**
 * THE SHELL CLIENT HANDS EACH PACKAGE THE DEVICE STORE AND THE ROUTES IT MAY HOLD there: only a route its manifest marks
 * `keep: true` that passes the one rule (`held-routes.ts`). Without a store nothing is handed, so everything stays in memory.
 */
import { describe, expect, test } from 'bun:test';
import type { HeldStore } from '@ferretry/kernel/manifest';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

const store: HeldStore = {
  get: async () => undefined,
  put: async () => {},
  drop: async () => {},
  wipe: async () => {},
};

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
  test('hands the store and answers keeps() for exactly the routes that may be held', async () => {
    const forPackage = await started(store);
    expect(forPackage.heldStore).toBe(store);
    expect(forPackage.keeps?.('GET /v1/ferrets')).toBe(true);
    expect(forPackage.keeps?.('GET /v1/secrets')).toBe(false);
    expect(forPackage.keeps?.('GET /v1/agenda/open')).toBe(false);
    expect(forPackage.keeps?.('POST /v1/ferrets')).toBe(false);
    expect(forPackage.keeps?.('GET /v1/ferrets/:ferretId/sends')).toBe(false);
    expect(forPackage.keeps?.('GET /v1/never-declared')).toBe(false);
  });

  test('hands nothing without a store', async () => {
    const forPackage = await started();
    expect(forPackage.heldStore).toBeUndefined();
    expect(forPackage.keeps).toBeUndefined();
  });
});
