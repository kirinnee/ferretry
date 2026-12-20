import { describe, expect, test } from 'bun:test';
import { device, fixedClock, testHost } from '@ferretry/kernel/testing';
import { addDuration, instantFromEpochMs, minutes } from '@ferretry/std';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS, NO_DEVICE_GRANTS } from '../../../contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, FakeStepUpWitness, holder } from '../../../contract/testing/index.ts';
import { GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { daemonImplementations } from '../../../../kernel/src/generated/plugins.ts';

/**
 * THE WORKER GATE, THROUGH GATE'S REAL ADMISSION (not the test host's stand-in, which ignores `principal`) over the remotes plugin's real manifest and half (loaded from the generated registry): only a registered worker opens `GET /v1/remotes/link`, and a paired browser device, however
 * granted and however freshly unlocked, is refused before the plugin's own accept runs. A worker is admitted nowhere else.
 * Delete `principal: 'worker'` from the manifest and the browser device in the first test is let in.
 */

const remotes = (): DaemonImplementation<any> => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === 'remotes');
  if (found === undefined) throw new Error('the generated registry has no remotes half');
  return found;
};

const NOW = '2026-12-19T09:00:00.000Z';
const WORKER = `fy_device_id_${'w'.repeat(22)}`;
const PHONE = `fy_device_id_${'p'.repeat(22)}`;
const LIMITED = `fy_device_id_${'l'.repeat(22)}`;
const hello = JSON.stringify({ t: 'hello', protocol: 'ferretry-remotes/1', name: 'mac mini', capabilities: ['ios'] });

async function host() {
  const clock = fixedClock(NOW);
  const now = instantFromEpochMs(Date.parse(NOW));
  const devices = new FakeDeviceProvider();
  const unlocked = addDuration(now, minutes(60));
  devices.enrol(holder(WORKER), NO_DEVICE_GRANTS, undefined, 'worker');
  devices.enrol(holder(PHONE), FULL_DEVICE_GRANTS, unlocked);
  devices.enrol(holder(LIMITED), { ...NO_DEVICE_GRANTS, fleet: { use: true, configure: false } }, unlocked);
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
    ferrets: () => new FakeFerretBearers(),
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
  return testHost({ plugins: [remotes()], gate, clock });
}

describe('GET /v1/remotes/link through the real Gate', () => {
  test('a paired browser device, fully granted and unlocked, is refused: worker_only', async () => {
    const h = await host();
    const link = await h.socket('/v1/remotes/link', { as: device(PHONE) });
    expect(link.response?.status).toBe(403);
    expect(link.response?.json()).toMatchObject({ code: 'worker_only' });
    expect(link.handler).toBeUndefined();
    await h.stop();
  });

  test('a limited browser device (fleet.use only) is refused the same way', async () => {
    const h = await host();
    expect((await h.socket('/v1/remotes/link', { as: device(LIMITED) })).response?.json()).toMatchObject({
      code: 'worker_only',
    });
    await h.stop();
  });

  test('a registered worker is admitted with no unlock, and is listed once it says hello', async () => {
    const h = await host();
    const link = await h.socket('/v1/remotes/link', { as: device(WORKER) });
    expect(link.response).toBeUndefined();
    link.handler?.fromClient(hello);
    expect(link.frames).toEqual([JSON.stringify({ t: 'welcome', protocol: 'ferretry-remotes/1', worker: WORKER })]);
    await h.stop();
  });

  test('a worker is refused on the list: its one door is the link', async () => {
    const h = await host();
    const list = await h.request('GET', '/v1/remotes', { as: device(WORKER) });
    expect(list.status).toBe(403);
    expect(list.json()).toMatchObject({ code: 'worker_not_admitted' });
    expect((await h.request('GET', '/v1/remotes', { as: device(PHONE) })).status).toBe(200);
    await h.stop();
  });
});
