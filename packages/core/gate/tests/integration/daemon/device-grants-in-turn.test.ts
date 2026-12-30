import { describe, expect, test } from 'bun:test';
import { ApiError, type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { toBase64Url } from '../../../../../plugins/access/daemon/lib/proof/binary.ts';
import { stepUpProvider } from '../../../../../plugins/access/daemon/step-up-provider.ts';
import { fixture, phone, laptop } from '../../../../../plugins/access/tests/support/daemon/step-up-fixture.ts';
import {
  assertion,
  CREDENTIAL_ID,
  es256Authenticator,
  ORIGIN,
  registration,
} from '../../../../../plugins/access/tests/support/daemon/passkey-authenticator.ts';
import { StatePairingRepository } from '../../../../../plugins/access/daemon/adapters/pairing/state-pairing-repository.ts';
import { DeviceGrantService } from '../../../../../plugins/access/daemon/lib/grants/devices.ts';
import { DeviceUnlockService } from '../../../../../plugins/access/daemon/lib/grants/unlock.ts';
import { PairingDeviceRegistry, PairingService } from '../../../../../plugins/access/daemon/lib/pairing/index.ts';
import { NO_PAIR_ASKS, pairingRoutes } from '../../../../../plugins/access/daemon/lib/routes/pairing.ts';
import { DevicesFile } from '../../../../../plugins/access/daemon/lib/wire.ts';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS, STEP_UP_ACTS } from '../../../contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, holder } from '../../../contract/testing/index.ts';
import { CLIENT_HEADER, GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';
import { ADMIN, carried, declaredRoute, local, request, WARDEN } from '../../unit/daemon/support.ts';
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const DID: any = `fy_daemon_${'a'.repeat(43)}`;
const KEY = Buffer.from([
  0x30,
  0x2a,
  0x30,
  0x05,
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70,
  0x03,
  0x21,
  0x00,
  ...new Array(32).fill(5),
]).toString('base64url');
async function machine() {
  const access = fixture({ window: { minutes: 0 }, nowMs: NOW, settings: {} });
  const auth = await es256Authenticator();
  const caller = { device: phone, hostLocal: false };
  await access.service.reopenRegistration({ hostLocal: true }, phone.deviceId);
  await access.service.registrationOptions(caller, ORIGIN);
  const made = await registration(auth);
  expect(
    (
      await access.service.register(caller, {
        credentialId: toBase64Url(CREDENTIAL_ID),
        clientDataJSON: toBase64Url(made.clientDataJSON),
        attestationObject: toBase64Url(made.attestationObject),
      })
    ).ok,
  ).toBe(true);
  let n = 0;
  const signed = async () => {
    const t = await assertion(auth, { auth: { signCount: ++n } });
    return {
      credentialId: toBase64Url(CREDENTIAL_ID),
      clientDataJSON: toBase64Url(t.clientDataJSON),
      authenticatorData: toBase64Url(t.authenticatorData),
      signature: toBase64Url(t.signature),
    };
  };
  const prove = async () => {
    await access.service.unlockOptions(caller, ORIGIN);
    expect((await access.service.unlock(caller, await signed())).ok).toBe(true);
    await access.service.stepUpOptions(caller, ORIGIN, STEP_UP_ACTS.widenDevice as never);
    expect((await access.service.stepUp(caller, await signed())).ok).toBe(true);
  };
  const folder = new MemoryStateFolder();
  const port = folder.port([DevicesFile]);
  let held: Promise<void> | undefined;
  let release: () => void = () => undefined;
  const state: any = new Proxy(port, {
    get(t: any, p) {
      if (p === 'write')
        return async (...a: any[]) => {
          if (held !== undefined) await held;
          return await t.write(...a);
        };
      const v = t[p];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  const repo = new StatePairingRepository(state);
  await repo.open({ daemonId: DID, daemonName: 'w' });
  for (const id of [phone.deviceId, laptop.deviceId])
    await repo.add({
      id,
      daemonId: DID,
      name: 'd',
      platform: 'browser',
      createdAt: '2026-12-22T11:00:00.000Z',
      lastSeenAt: '2026-12-22T12:00:00.000Z',
      publicKey: KEY,
      grants: FULL_DEVICE_GRANTS,
    } as any);
  const pairing = new PairingService({
    daemonId: DID,
    daemonName: 'w',
    reach: () => ({}),
    carriers: { current: () => [] },
    clock: { now: () => NOW },
    cryptography: {},
    devices: repo,
    credentials: new PairingDeviceRegistry(DID, await repo.list()),
  } as never);
  const log: string[] = [];
  const audit: any = {
    record: async (e: any) =>
      void log.push(...e.changes.map((c: string) => `${String(e.actor).slice(0, 8)} ${c.split('/')[1]}`)),
  };
  const grants = new DeviceGrantService({
    devices: pairing,
    daemonWide: () => DEFAULT_GATE_CONFIG.grants,
    audit,
    clock: { nowMs: () => NOW },
    clientName: 'fy',
  } as any);
  const routes = pairingRoutes(
    pairing as any,
    grants,
    new DeviceUnlockService({ devices: pairing, audit, clock: { nowMs: () => NOW } } as any),
    NO_PAIR_ASKS,
  );
  // The real provider's answer: the LIVE registry, asked at admission.
  const fake = new FakeDeviceProvider();
  const until = instantFromEpochMs(NOW + 3_600_000);
  const devices: any = {
    generation: () => fake.generation(),
    watch: (l: any) => fake.watch(l),
    standing: (id: string) => {
      const g = pairing.deviceGrants(id);
      return g === undefined
        ? 'unknown'
        : { kind: 'device', holder: holder(id), grants: g, platform: 'browser', unlockedUntil: until };
    },
  };
  const witness = stepUpProvider(() => access.service);
  const gate = new GateAdmission({
    tokens: () => ({ admin: ADMIN, warden: WARDEN }),
    ferrets: () => new FakeFerretBearers(),
    devices: () => devices,
    members: () => undefined,
    policy: () => DEFAULT_GATE_CONFIG,
    remedies: () => undefined,
    stepUps: new FailClosedStepUps(() => witness),
    now: () => instantFromEpochMs(NOW),
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  } as any);
  const T = '/v1/pair/devices/:deviceId/grants';
  const descriptor = await declaredRoute(`PATCH ${T}`);
  const patch = async (who: 'host' | 'phone', id: string, body: unknown): Promise<string> => {
    const params = new Map([['deviceId', id]]);
    const r = request({
      method: 'PATCH',
      path: T.replace(':deviceId', id),
      ...(who === 'host'
        ? { bearer: ADMIN, arrival: local(), headers: { [CLIENT_HEADER]: 'cli' } }
        : { device: phone.deviceId, appSession: phone.appSession, arrival: carried() }),
    } as any);
    const d: any = gate.admit({ table: 'route', descriptor, request: r, params });
    if (d.outcome !== 'admitted') return `refused at the door ${d.response.status}`;
    const served: ApiRequest = {
      ...r,
      query: queryFrom([]),
      headers: headersFrom({}),
      text: async () => JSON.stringify(body),
    } as any;
    try {
      const a: any = await (routes.find(x => x.method === 'PATCH' && x.path === T) as any).handle({
        request: served,
        params,
        ...d.standing,
      });
      return `${a.status}`;
    } catch (e) {
      if (e instanceof ApiError) return `${e.status} ${e.code}`;
      throw e;
    }
  };
  const end = async (id: string) =>
    `live ${pairing.deviceGrants(id)?.terminal.use} file ${(await new StatePairingRepository(folder.port([DevicesFile])).open({ daemonId: DID, daemonName: 'w' })).devices.find(d => d.id === id)?.grants.terminal.use}`;
  const hold = () => {
    held = new Promise<void>(resolve => {
      release = resolve;
    });
  };
  const let_go = () => {
    release();
    held = undefined;
  };
  return { patch, prove, end, log, pairing, access, hold, let_go };
}
const ON = { terminal: { use: true } },
  OFF = { terminal: { use: false } };
/**
 * A device's permissions are judged from what is true then, THROUGH GATE'S REAL ADMISSION: the phone's request is admitted with
 * the standing it had at the door; the owner's change to it lands first (held on the document's write, so the order is forced);
 * the phone's request then finds the right gone and cannot turn it on again, for itself or for another device.
 */
describe('a device that lost a right while its request waited', () => {
  test('cannot turn it on again for itself', async () => {
    const m = await machine();
    await m.prove();
    m.hold();
    const lost = m.patch('host', phone.deviceId, OFF);
    const again = m.patch('phone', phone.deviceId, ON);
    m.let_go();
    const [first, second] = [await lost, await again];
    expect(first).toBe('200');
    expect(second).toStartWith('403');
    expect(await m.end(phone.deviceId)).toBe('live false file false');
  });
  test('cannot give it to another device', async () => {
    const m = await machine();
    await m.patch('host', laptop.deviceId, OFF);
    await m.prove();
    m.hold();
    const lost = m.patch('host', phone.deviceId, OFF);
    const give = m.patch('phone', laptop.deviceId, ON);
    m.let_go();
    const [first, second] = [await lost, await give];
    expect(first).toBe('200');
    expect(second).toStartWith('403');
    expect(await m.end(laptop.deviceId)).toBe('live false file false');
  });
});
