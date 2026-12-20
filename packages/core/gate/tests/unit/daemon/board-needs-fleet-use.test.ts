import { expect, test } from 'bun:test';
import { FULL_DEVICE_GRANTS, LIMITED_DEVICE_GRANTS, type CapabilityGrants } from '../../../contract/index.ts';
import { ADMIN, declaredRoute, local, request, world } from './support.ts';

/**
 * `GET /v1/board/projects/:projectId/needs` answers task counts and the id of one task, so it asks the grant the Board's own
 * task reads ask (`fleet.use`): the REAL `GateAdmission` over the route AS THE SHIPPED Board manifest declares it, beside
 * `GET /v1/board/counts` for every kind of caller. A device narrowed off `fleet.use` is refused; a `--limited` device, which
 * holds `fleet.use`, reads it. (A ferret caller reads the tasks alone: Board's route tests.)
 */

const NEEDS = 'GET /v1/board/projects/:projectId/needs';
const COUNTS = 'GET /v1/board/counts';

const NO_FLEET_USE: CapabilityGrants = {
  ...FULL_DEVICE_GRANTS,
  fleet: { use: false, configure: false },
} as CapabilityGrants;
const FLEET_USE_ONLY: CapabilityGrants = {
  ...LIMITED_DEVICE_GRANTS,
  fleet: { use: true, configure: false },
} as CapabilityGrants;

async function outcomes(key: string) {
  const route = await declaredRoute(key);
  const w = world();
  w.enrol('narrowed', NO_FLEET_USE);
  w.enrol('full', FULL_DEVICE_GRANTS);
  w.enrol('limited', FLEET_USE_ONLY);
  const ask = (options: Parameters<typeof request>[0]): string => {
    const decision = w.gate.admit({
      table: 'route',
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
    host: ask({ bearer: ADMIN, arrival: local() }),
  };
}

test('the needs read asks fleet.use, as the board’s counts do', async () => {
  const needs = await declaredRoute(NEEDS);
  expect(needs.capability).toMatchObject({ capability: 'fleet', axis: 'use' });
});

test('a device narrowed off fleet.use is refused the needs read as it is refused the counts', async () => {
  const needs = await outcomes(NEEDS);
  const counts = await outcomes(COUNTS);
  expect(needs.narrowed).toBe('403 grant_device_not_granted');
  expect(needs.narrowed).toBe(counts.narrowed);
});

test('a default device, a --limited device and the owner at the machine read the needs as they read the counts', async () => {
  const needs = await outcomes(NEEDS);
  const counts = await outcomes(COUNTS);
  for (const caller of ['full', 'limited', 'host'] as const) {
    expect(needs[caller]).toBe('admitted');
    expect(needs[caller]).toBe(counts[caller]);
  }
});
