import { describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { FROZEN_ROUTES } from '../../../src/client/frozen-routes.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

const updates = surface('updates', {
  routes: ['GET /v1/update-door', 'POST /v1/update-door', 'GET /v1/daemon/update'],
});
const access = surface('access', {
  routes: [
    'POST /v1/unlock/options',
    'POST /v1/unlock',
    'POST /v1/step-up/options',
    'POST /v1/step-up',
    'GET /v1/passkeys',
  ],
});
const compiled = [...CORE, updates, access];

async function machine(overrides: Parameters<typeof inventoryOf>[1]) {
  const transport = new FakeTransport(request =>
    request.path === '/v1/plugins'
      ? json(inventoryOf(compiled, overrides))
      : request.path === '/v1/health'
        ? json({ protocol: 1, version: '5.0.0' })
        : json({ door: 1 }),
  );
  const client = new DaemonClient({ transport, surfaces: compiled });
  await client.start();
  return { client, transport };
}
const BEHIND = { kernel: { contract: 'older' }, updates: { contract: 'older' }, access: { contract: 'older' } };

describe('a machine of another build', () => {
  test('six routes and no other: the update door, and the passkey it asks for', () => {
    expect([...FROZEN_ROUTES].sort()).toEqual([
      'GET /v1/update-door',
      'POST /v1/step-up',
      'POST /v1/step-up/options',
      'POST /v1/unlock',
      'POST /v1/unlock/options',
      'POST /v1/update-door',
    ]);
  });

  test('answers those six, while every other call is stopped before it is sent', async () => {
    const { client, transport } = await machine(BEHIND);
    expect(client.standing('updates')).toEqual({ state: 'blocked', reason: 'core' });
    for (const route of FROZEN_ROUTES) {
      const caller = route.includes('update-door') ? 'updates' : 'access';
      expect(await client.forPackage(caller).call(route)).toEqual({ door: 1 });
    }
    const sent = transport.requests.length;
    expect(client.forPackage('updates').call('GET /v1/daemon/update')).rejects.toMatchObject({ code: 'plugin_paused' });
    expect(client.forPackage('access').call('GET /v1/passkeys')).rejects.toMatchObject({ code: 'plugin_paused' });
    await Promise.resolve();
    expect(transport.requests).toHaveLength(sent);
  });

  test('the passkey prompt reaches such a machine for its ceremony, and for nothing else', async () => {
    const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
    daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
    const { transport } = await machine(BEHIND);
    const runtime = new ShellRuntime({
      appVersion: '5.0.0',
      surfaces: compiled,
      daemons,
      connect: async () => transport,
      openingGraceMs: 0,
    });
    runtime.connection('d1');
    for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(runtime.client('d1', 'access')).toBeUndefined();
    const client = runtime.passkeyClient('d1', 'access');
    expect(await client?.call('POST /v1/step-up/options')).toEqual({ door: 1 });
    expect(client?.call('GET /v1/passkeys')).rejects.toMatchObject({ code: 'plugin_paused' });
    daemons.remove('d1');
  });

  test('a machine where Updates is off or missing is asked nothing', async () => {
    for (const updatesThere of [{ on: false }, null]) {
      const { client } = await machine({ updates: updatesThere });
      expect(client.forPackage('updates').call('GET /v1/update-door')).rejects.toMatchObject({ code: 'plugin_paused' });
    }
  });
});
