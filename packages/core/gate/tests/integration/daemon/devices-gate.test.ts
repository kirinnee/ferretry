import { describe, expect, test } from 'bun:test';
import { device, ferret, fixedClock, testHost } from '@ferretry/kernel/testing';
import { addDuration, instantFromEpochMs, minutes } from '@ferretry/std';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS, NO_DEVICE_GRANTS } from '../../../contract/index.ts';
import { bearerDigest } from '../../../daemon/lib/api/authentication.ts';
import { FakeDeviceProvider, FakeFerretBearers, FakeStepUpWitness, holder } from '../../../contract/testing/index.ts';
import { GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';
import type { FerretId } from '@ferretry/kernel/contract';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { daemonImplementations } from '../../../../kernel/src/generated/plugins.ts';

/**
 * THE PHONE-SCREEN GATE, THROUGH GATE'S REAL ADMISSION (not the test host's stand-in, which ignores `principal` and the unlock)
 * over the devices plugin's real manifest and half and the remotes half it reads, both from the generated registry. Every
 * `/v1/devices*` route and the stream is a person's route that asks the `device` capability. With no worker linked, an admitted
 * call reaches the plugin and answers `404 no_phone` (or 200 for the list); that is how "got past Gate" is read here.
 * Delete `capability: USE_DEVICE` from the stream (or any route) in the manifest and the "no device grant" test goes red.
 */

const half = (id: string): DaemonImplementation<any> => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const NOW = '2026-12-19T09:00:00.000Z';
const WORKER = `fy_device_id_${'w'.repeat(22)}`;
const FULL = `fy_device_id_${'f'.repeat(22)}`;
const LOCKED = `fy_device_id_${'k'.repeat(22)}`;
const LIMITED = `fy_device_id_${'l'.repeat(22)}`;
const NO_DEVICE = `fy_device_id_${'n'.repeat(22)}`;
const USE_ONLY = `fy_device_id_${'u'.repeat(22)}`;

const PHONE_PATH = `/v1/devices/${WORKER}/pixel-1`;
/** Every route of the plugin, each asking one axis of `device`. */
const ROUTES = [
  { method: 'GET', path: '/v1/devices', axis: 'use' },
  { method: 'POST', path: `${PHONE_PATH}/open`, axis: 'configure' },
  { method: 'POST', path: `${PHONE_PATH}/close`, axis: 'configure' },
  { method: 'POST', path: `${PHONE_PATH}/control`, axis: 'use', body: { act: 'take-over' } },
  { method: 'GET', path: `${PHONE_PATH}/tree`, axis: 'use' },
] as readonly { method: string; path: string; axis: 'use' | 'configure'; body?: unknown }[];
const FERRET_TOKEN = `fys_${'a'.repeat(43)}`;
const AS_FERRET = { as: ferret('F12'), headers: { authorization: `Bearer ${FERRET_TOKEN}` } } as const;
const STREAM = `${PHONE_PATH}/stream`;

async function host() {
  const clock = fixedClock(NOW);
  const now = instantFromEpochMs(Date.parse(NOW));
  const devices = new FakeDeviceProvider();
  const ferrets = new FakeFerretBearers();
  ferrets.issue(bearerDigest(FERRET_TOKEN), 'F12' as FerretId);
  const unlocked = addDuration(now, minutes(60));
  devices.enrol(holder(WORKER), NO_DEVICE_GRANTS, undefined, 'worker');
  devices.enrol(holder(FULL), FULL_DEVICE_GRANTS, unlocked);
  devices.enrol(holder(LOCKED), FULL_DEVICE_GRANTS, undefined);
  devices.enrol(holder(LIMITED), { ...NO_DEVICE_GRANTS, fleet: { use: true, configure: false } }, unlocked);
  // Full on everything the old capabilities knew, and nothing on `device`: a device paired before the capability existed.
  devices.enrol(holder(NO_DEVICE), { ...FULL_DEVICE_GRANTS, device: { use: false, configure: false } }, unlocked);
  devices.enrol(holder(USE_ONLY), { ...FULL_DEVICE_GRANTS, device: { use: true, configure: false } }, unlocked);
  const stepUps = new FakeStepUpWitness({
    nowMs: () => Date.parse(NOW),
    settings: () => DEFAULT_GATE_CONFIG.security,
    unlockedUntil: id => {
      const standing = devices.standing(holder(id));
      return typeof standing === 'object' && standing.unlockedUntil !== undefined
        ? Date.parse(NOW) + 60 * 60_000
        : undefined;
    },
  });
  const gate = new GateAdmission({
    tokens: () => ({
      admin: 'admin-token-for-tests-0000000000000000000000',
      warden: 'warden-token-for-tests-000000000000000000000',
    }),
    ferrets: () => ferrets,
    devices: () => devices,
    members: () => undefined,
    policy: () => DEFAULT_GATE_CONFIG,
    remedies: () => undefined,
    stepUps: new FailClosedStepUps(() => stepUps),
    now: () => now,
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  });
  // The plugin's own `GatePort` need (audit, policy) is a stand-in; ADMISSION is the real `gate` above.
  const port = { audit: async () => undefined, policy: () => undefined };
  return testHost({ plugins: [half('remotes'), half('devices')], gate, clock, fakes: { gate: port } });
}

/** What a call answered: its status and its `code`, or `admitted` when Gate let it through to the plugin (any answer from it). */
const GATE_REFUSALS = new Set([401, 403]);

describe('/v1/devices* through the real Gate', () => {
  for (const route of ROUTES) {
    describe(`${route.method} ${route.path.replace(WORKER, ':worker').replace('pixel-1', ':phone')} (device.${route.axis})`, () => {
      test('a worker is refused: worker_not_admitted', async () => {
        const h = await host();
        const res = await h.request(route.method, route.path, { as: device(WORKER), body: route.body });
        expect([res.status, res.json()]).toMatchObject([403, { code: 'worker_not_admitted' }]);
        await h.stop();
      });

      test('a limited device (fleet.use only) is refused', async () => {
        const h = await host();
        const res = await h.request(route.method, route.path, { as: device(LIMITED), body: route.body });
        expect(res.status).toBe(403);
        expect(res.json()).toMatchObject({ code: expect.stringMatching(/^grant_/) });
        await h.stop();
      });

      test('a full device that has not unlocked the machine is refused: unlock_required', async () => {
        const h = await host();
        const res = await h.request(route.method, route.path, { as: device(LOCKED), body: route.body });
        expect([res.status, res.json()]).toMatchObject([401, { code: 'unlock_required' }]);
        await h.stop();
      });

      test('a device whose grant lacks `device` is refused', async () => {
        const h = await host();
        const res = await h.request(route.method, route.path, { as: device(NO_DEVICE), body: route.body });
        expect(res.status).toBe(403);
        expect(res.json()).toMatchObject({ code: expect.stringMatching(/^grant_/) });
        await h.stop();
      });

      test('a ferret is refused: owner_only', async () => {
        const h = await host();
        const res = await h.request(route.method, route.path, { ...AS_FERRET, body: route.body });
        expect([res.status, res.json()]).toMatchObject([403, { code: 'owner_only' }]);
        await h.stop();
      });

      test('an unlocked full device is admitted (the plugin answers, with no worker linked)', async () => {
        const h = await host();
        const res = await h.request(route.method, route.path, { as: device(FULL), body: route.body });
        expect(GATE_REFUSALS.has(res.status)).toBe(false);
        expect(res.status).toBe(route.path === '/v1/devices' ? 200 : 404);
        await h.stop();
      });

      test(`a device holding only the other axis is ${route.axis === 'configure' ? 'refused (use cannot configure)' : 'admitted'}`, async () => {
        const h = await host();
        const res = await h.request(route.method, route.path, { as: device(USE_ONLY), body: route.body });
        if (route.axis === 'configure') {
          expect(res.status).toBe(403);
          expect(res.json()).toMatchObject({ code: expect.stringMatching(/^grant_/) });
        } else expect(GATE_REFUSALS.has(res.status)).toBe(false);
        await h.stop();
      });
    });
  }
});

describe('GET /v1/devices/:worker/:phone/stream through the real Gate', () => {
  test('a worker is refused: worker_not_admitted, and no stream handler runs', async () => {
    const h = await host();
    const s = await h.socket(STREAM, { as: device(WORKER) });
    expect(s.response?.status).toBe(403);
    expect(s.response?.json()).toMatchObject({ code: 'worker_not_admitted' });
    expect(s.handler).toBeUndefined();
    await h.stop();
  });

  test('a limited device, a device with no `device` grant and a locked full device are refused before the handler', async () => {
    const h = await host();
    const limited = await h.socket(STREAM, { as: device(LIMITED) });
    expect(limited.response?.status).toBe(403);
    expect(limited.handler).toBeUndefined();
    const none = await h.socket(STREAM, { as: device(NO_DEVICE) });
    expect(none.response?.status).toBe(403);
    expect(none.response?.json()).toMatchObject({ code: expect.stringMatching(/^grant_/) });
    expect(none.handler).toBeUndefined();
    const locked = await h.socket(STREAM, { as: device(LOCKED) });
    expect([locked.response?.status, locked.response?.json()]).toMatchObject([401, { code: 'unlock_required' }]);
    expect(locked.handler).toBeUndefined();
    await h.stop();
  });

  test('a ferret is refused: owner_only', async () => {
    const h = await host();
    const s = await h.socket(STREAM, AS_FERRET);
    expect([s.response?.status, s.response?.json()]).toMatchObject([403, { code: 'owner_only' }]);
    await h.stop();
  });

  test('an unlocked full device and a use-only device are admitted (the plugin then answers no_phone: nothing is linked)', async () => {
    const h = await host();
    for (const id of [FULL, USE_ONLY]) {
      const s = await h.socket(STREAM, { as: device(id) });
      expect(s.response?.status).not.toBe(401);
      expect(s.response?.json()).toMatchObject({ code: 'no_phone' });
    }
    await h.stop();
  });
});
