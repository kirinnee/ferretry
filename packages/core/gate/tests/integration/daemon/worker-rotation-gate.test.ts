import { describe, expect, test } from 'bun:test';
import { device, ferret, fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { addDuration, instantFromEpochMs, minutes } from '@ferretry/std';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS, NO_DEVICE_GRANTS } from '../../../contract/index.ts';
import { bearerDigest } from '../../../daemon/lib/api/authentication.ts';
import { FakeDeviceProvider, FakeFerretBearers, FakeStepUpWitness, holder } from '../../../contract/testing/index.ts';
import { GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';
import type { FerretId } from '@ferretry/kernel/contract';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import { daemonImplementations } from '../../../../kernel/src/generated/plugins.ts';

/**
 * A WORKER'S KEY ROTATION ROUTE, THROUGH GATE'S REAL ADMISSION (never a fake Gate: the test host's stand-in ignores `principal`)
 * over Access's real manifest and half, from the generated registry. `POST /v1/workers/key` is a registered worker's alone:
 * a browser device however granted and unlocked, the admin token, a ferret and a worker on any OTHER route are all refused by
 * Gate before Access runs. "Admitted" is read as getting an answer from Access itself (here `worker_key_not_a_worker`: Access's
 * own record does not hold this stand-in worker), which a Gate refusal never says.
 * Delete `principal: 'worker'` from the route in the manifest and the browser device and the admin token are let in.
 */

const access = (): DaemonImplementation<any> => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === 'access');
  if (found === undefined) throw new Error('the generated registry has no access half');
  return found;
};

const NOW = '2026-12-20T09:00:00.000Z';
const WORKER = `fy_device_id_${'w'.repeat(22)}`;
const PHONE = `fy_device_id_${'p'.repeat(22)}`;
const LIMITED = `fy_device_id_${'l'.repeat(22)}`;
const ADMIN = 'admin-token-for-tests-0000000000000000000000';
const FERRET_TOKEN = `fys_${'a'.repeat(43)}`;
const BODY = JSON.stringify({ deviceKey: 'M'.repeat(59), proof: 'p'.repeat(86) });
const ROTATE = '/v1/workers/key';

async function host() {
  const clock = fixedClock(NOW);
  const now = instantFromEpochMs(Date.parse(NOW));
  const devices = new FakeDeviceProvider();
  const ferrets = new FakeFerretBearers();
  ferrets.issue(bearerDigest(FERRET_TOKEN), 'F12' as FerretId);
  const unlocked = addDuration(now, minutes(60));
  devices.enrol(holder(WORKER), NO_DEVICE_GRANTS, undefined, 'worker');
  devices.enrol(holder(PHONE), FULL_DEVICE_GRANTS, unlocked);
  devices.enrol(holder(LIMITED), { ...NO_DEVICE_GRANTS, fleet: { use: true, configure: false } }, unlocked);
  const stepUps = new FakeStepUpWitness({
    nowMs: () => Date.parse(NOW),
    settings: () => DEFAULT_GATE_CONFIG.security,
    unlockedUntil: id =>
      devices.standing(holder(id)) !== undefined && id !== WORKER ? Date.parse(NOW) + 60 * 60_000 : undefined,
  });
  const gate = new GateAdmission({
    tokens: () => ({ admin: ADMIN, warden: 'warden-token-for-tests-000000000000000000000' }),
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
  const port = { audit: async () => undefined, policy: () => undefined };
  return testHost({ plugins: [access()], gate, clock, fakes: { gate: port, asks: new StubAsksV2() } });
}

describe('POST /v1/workers/key through the real Gate', () => {
  test('a paired browser device, fully granted and unlocked, is refused: worker_only', async () => {
    const h = await host();
    const res = await h.request('POST', ROTATE, { as: device(PHONE), body: BODY });
    expect([res.status, res.json()]).toMatchObject([403, { code: 'worker_only' }]);
    await h.stop();
  });

  test('a limited browser device is refused the same way', async () => {
    const h = await host();
    const res = await h.request('POST', ROTATE, { as: device(LIMITED), body: BODY });
    expect(res.json()).toMatchObject({ code: 'worker_only' });
    await h.stop();
  });

  test('the host admin token is refused: worker_only', async () => {
    const h = await host();
    const res = await h.request('POST', ROTATE, {
      as: owner(),
      headers: { authorization: `Bearer ${ADMIN}` },
      body: BODY,
    });
    expect([res.status, res.json()]).toMatchObject([403, { code: 'worker_only' }]);
    await h.stop();
  });

  test('a ferret is refused: owner_only (a person route), and no ferret token reaches the worker rule', async () => {
    const h = await host();
    const res = await h.request('POST', ROTATE, {
      as: ferret('F12'),
      headers: { authorization: `Bearer ${FERRET_TOKEN}` },
      body: BODY,
    });
    expect([res.status, res.json()]).toMatchObject([403, { code: 'owner_only' }]);
    await h.stop();
  });

  test('a registered worker is admitted with no unlock: Access itself answers (not a Gate refusal)', async () => {
    const h = await host();
    const res = await h.request('POST', ROTATE, { as: device(WORKER), body: BODY });
    expect(res.json()).not.toMatchObject({ code: 'worker_only' });
    expect(res.json()).not.toMatchObject({ code: 'worker_not_admitted' });
    expect(res.json()).not.toMatchObject({ code: 'unlock_required' });
    expect(res.json()).toMatchObject({ code: 'worker_key_not_a_worker' });
    await h.stop();
  });

  test('a worker is refused on every other Access route: worker_not_admitted', async () => {
    const h = await host();
    for (const [method, path] of [
      ['GET', '/v1/pair/devices'],
      ['POST', '/v1/step-up'],
      ['POST', '/v1/unlock'],
      ['GET', '/v1/passkeys'],
    ] as const) {
      const res = await h.request(method, path, { as: device(WORKER), body: method === 'POST' ? '{}' : undefined });
      expect([res.status, res.json()]).toMatchObject([403, { code: 'worker_not_admitted' }]);
    }
    await h.stop();
  });
});
