import { describe, expect, test } from 'bun:test';
import { PROTOCOL } from '@ferretry/kernel/contract';
import { cap } from '../../../../contract/index.ts';
import {
  ADMIN,
  admit,
  carried,
  declaredRoutes,
  descriptor,
  FERRET_TOKEN,
  local,
  request,
  WARDEN,
  world,
} from '../support.ts';

/**
 * The worker gate (W2): a registered worker machine is admitted ONLY on a route that says `principal: 'worker'`, and such a
 * route admits ONLY a worker. A route that says nothing refuses a worker, so a forgotten declaration fails closed.
 */

const NOT_ADMITTED = '403 worker_not_admitted';
const WORKER_ONLY = '403 worker_only';

const plain = descriptor({ path: '/v1/plain' });
const exempt = descriptor({ path: '/v1/exempt', unlockExempt: true });
const granted = descriptor({ path: '/v1/granted', capability: cap('fleet', 'use') });
const link = descriptor({
  method: 'GET',
  path: '/v1/worker/link',
  minimum: 'authenticated',
  principal: 'worker',
});

describe('W2 admission matrix: worker x route kind', () => {
  test('a worker is refused on a normal route, an unlock-exempt route and a governed route', () => {
    const w = world();
    w.enrolWorker('rig');
    for (const route of [plain, exempt, granted]) expect(admit(w, route, { device: 'rig' }).outcome).toBe(NOT_ADMITTED);
  });

  test('a worker is admitted on its own route, locked: it holds no passkey, so no unlock is asked', () => {
    const w = world();
    w.enrolWorker('rig');
    expect(admit(w, link, { device: 'rig' }).outcome).toBe('admitted');
    // The same machine that wants a person on opening serves a worker its link and nothing else.
    expect(admit(w, plain, { device: 'rig' }).outcome).toBe(NOT_ADMITTED);
  });

  test('a worker is refused on a public route too: its one door is its own route', () => {
    const w = world();
    w.enrolWorker('rig');
    const health = descriptor({ path: '/v1/health', minimum: 'none' });
    expect(admit(w, health).outcome).toBe('admitted');
    expect(admit(w, health, { device: 'rig' }).outcome).toBe(NOT_ADMITTED);
  });

  test('a worker route never counts as public, whatever its minimum says', () => {
    const w = world();
    const odd = descriptor({ path: '/v1/worker/odd', minimum: 'none', principal: 'worker' });
    expect(admit(w, odd).outcome).toBe('401 unauthorized');
    expect(admit(w, odd, { arrival: carried() }).outcome).toBe('401 unauthorized');
  });

  test('a worker whose record is revoked, or unknown, is still refused like any stranger on its own route', () => {
    const w = world();
    w.enrolWorker('rig');
    w.devices.revoke('rig' as never);
    expect(admit(w, link, { device: 'rig' }).outcome).toBe('401 unauthorized');
    expect(admit(w, link, { device: 'nobody' }).outcome).toMatch(/^403 /u);
  });

  test('re-admitting an open stream asks the same question, so a stream cannot outlive the declaration it was opened on', () => {
    const w = world();
    w.enrolWorker('rig');
    const call = admit(w, link, { device: 'rig' }).call;
    expect(w.gate.readmit(call, link)).toBe(true);
    expect(w.gate.readmit(call, plain)).toBe(false);
  });
});

describe('W2 admission matrix: everyone else x the worker route', () => {
  test('a paired browser device, even fully granted and unlocked, is refused on a worker route', () => {
    const w = world();
    w.enrol('phone');
    expect(admit(w, link, { device: 'phone' }).outcome).toBe(WORKER_ONLY);
    expect(admit(w, plain, { device: 'phone' }).outcome).toBe('admitted');
  });

  test('the owner, a ferret, a warden and an anonymous caller are refused on a worker route', () => {
    const w = world();
    expect(admit(w, link, { bearer: ADMIN, arrival: local() }).outcome).toBe(WORKER_ONLY);
    expect(admit(w, link, { bearer: FERRET_TOKEN, arrival: local(true) }).outcome).toBe(WORKER_ONLY);
    expect(admit(w, link, { bearer: WARDEN, arrival: local() }).outcome).toBe(WORKER_ONLY);
    expect(admit(w, link).outcome).toBe('401 unauthorized');
  });
});

describe('W2 the shipped manifests', () => {
  test('no shipped route admits a worker yet, so a worker is refused on every one of them', async () => {
    const w = world();
    w.enrolWorker('rig');
    const routes = [...(await declaredRoutes())].filter(([, route]) => route.principal === undefined);
    expect(routes.length).toBeGreaterThan(100);
    const answers = routes.map(
      ([key, route]) => [key, route, admit(w, route, { device: 'rig', method: route.method }).outcome] as const,
    );
    expect(answers.filter(([, , outcome]) => outcome === 'admitted').map(([key]) => key)).toEqual([]);
    // A route only the machine itself may call (`privilegedOnly`, or the admin token alone) answers its own refusal first; every other one names the worker gate.
    expect(
      answers
        .filter(
          ([, route, outcome]) =>
            route.privilegedOnly !== true && route.minimum !== 'admin-token' && outcome !== NOT_ADMITTED,
        )
        .map(([key]) => key),
    ).toEqual([]);
  });

  test('a worker is refused on the pairing mint and on a passkey route, unlock-exempt or not', async () => {
    const w = world();
    w.enrolWorker('rig');
    for (const key of [
      'POST /v1/pair/code',
      'POST /v1/passkeys',
      'POST /v1/unlock',
      'POST /v1/step-up',
      'GET /v1/plugins',
    ]) {
      const route = (await declaredRoutes()).get(key);
      if (route === undefined) throw new Error(`no manifest declares ${key}`);
      expect(admit(w, route, { device: 'rig', method: route.method }).outcome).toBe(NOT_ADMITTED);
    }
  });
});

describe('W2 inventory: a worker machine sees no plugin', () => {
  const inventory = { protocol: PROTOCOL, plugins: [{ id: 'fixture', on: true, contract: 'fixture' }] };
  const surfaces = new Map([['fixture', [descriptor({ path: '/v1/fixture' })]]]);

  test('a registered worker is shown an empty inventory, where a paired browser device is shown the plugin', () => {
    const w = world();
    w.enrolWorker('rig');
    w.enrol('phone');
    expect(w.gate.project(request({ device: 'phone' }), inventory, surfaces).plugins).toHaveLength(1);
    expect(w.gate.project(request({ device: 'rig' }), inventory, surfaces)).toEqual({
      protocol: PROTOCOL,
      plugins: [],
    });
  });
});
