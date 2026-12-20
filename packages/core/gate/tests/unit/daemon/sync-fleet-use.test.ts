import { expect, test } from 'bun:test';
import { FULL_DEVICE_GRANTS, LIMITED_DEVICE_GRANTS, type CapabilityGrants } from '../../../contract/index.ts';
import { ADMIN, carried, declaredRoute, local, request, world } from './support.ts';

/**
 * Device Sync serves fleet rows, one ferret's status and the agenda summary over `GET /v1/sync`. What a device may read
 * through those objects is never more than the routes give it today: the REAL `GateAdmission` over the socket AS THE
 * SHIPPED kernel manifest declares it (`declaredRoute` loads the manifests, so a descriptor that loses its demand fails
 * here), compared with `GET /v1/ferrets` for every kind of caller. A device narrowed off `fleet.use` and a device that has
 * not unlocked the machine are refused the stream exactly as they are refused the list; a `--limited` device, which holds
 * `fleet.use`, follows it as it reads it. (Whether each object admits the caller is the source's `allows`, in the
 * Ferrets and Asks unit tests: only a paired device, whatever the socket admits.)
 */

const NO_FLEET_USE: CapabilityGrants = {
  ...FULL_DEVICE_GRANTS,
  fleet: { use: false, configure: false },
} as CapabilityGrants;
const FLEET_USE_ONLY: CapabilityGrants = {
  ...LIMITED_DEVICE_GRANTS,
  fleet: { use: true, configure: false },
} as CapabilityGrants;

async function outcomes(key: string, table: 'route' | 'socket') {
  const route = await declaredRoute(key);
  const w = world();
  w.enrol('narrowed', NO_FLEET_USE);
  w.enrol('full', FULL_DEVICE_GRANTS);
  w.enrol('limited', FLEET_USE_ONLY);
  w.enrol('locked', FULL_DEVICE_GRANTS, false);
  const ask = (options: Parameters<typeof request>[0]): string => {
    const decision = w.gate.admit({
      table,
      descriptor: route,
      request: request({ method: route.method, path: route.path, ...options }),
      params: new Map(),
    });
    if (decision.outcome === 'admitted') return 'admitted';
    const body = JSON.parse(String(decision.response.body)) as { code?: string };
    return `${decision.response.status} ${body.code ?? ''}`.trim();
  };
  return {
    route,
    narrowed: ask({ device: 'narrowed' }),
    full: ask({ device: 'full' }),
    limited: ask({ device: 'limited' }),
    locked: ask({ device: 'locked' }),
    host: ask({ bearer: ADMIN, arrival: local() }),
    relayedAdmin: ask({ bearer: ADMIN, arrival: carried('relay') }),
  };
}

test('GET /v1/sync asks fleet.use, as every fleet read does', async () => {
  const route = await declaredRoute('GET /v1/sync');
  expect(route.capability).toMatchObject({ capability: 'fleet', axis: 'use' });
});

test('a device narrowed off fleet.use, and a locked one, are refused the sync stream as they are refused the fleet list', async () => {
  const stream = await outcomes('GET /v1/sync', 'socket');
  const list = await outcomes('GET /v1/ferrets', 'route');
  expect(stream.narrowed).toBe('403 grant_device_not_granted');
  expect(stream.narrowed).toBe(list.narrowed);
  expect(stream.locked).not.toBe('admitted');
  expect(stream.locked).toBe(list.locked);
});

test('a device that holds fleet.use (a default one, a --limited one) and the owner at the machine are admitted to the stream as to the list', async () => {
  const stream = await outcomes('GET /v1/sync', 'socket');
  const list = await outcomes('GET /v1/ferrets', 'route');
  for (const caller of ['full', 'limited', 'host'] as const) {
    expect(stream[caller]).toBe('admitted');
    expect(stream[caller]).toBe(list[caller]);
  }
});

test('the admin token carried over a relay is remote, so a narrowed grant governs it and the stream never admits it more than the list does', async () => {
  const stream = await outcomes('GET /v1/sync', 'socket');
  const list = await outcomes('GET /v1/ferrets', 'route');
  expect(stream.relayedAdmin).toBe(list.relayedAdmin);
});
