/**
 * ONE APPROVAL FOR MANY CHANGES, with a real passkey each time (docs/config-files.md "One approval for several changes").
 *
 * Five held files of one ferret. Before: each confirm asks its own passkey, so FIVE touches. Now: `POST /v1/config/confirm-set`
 * asks ONE, bound to exactly that list. A proof for one file does not open the list, a proof for the list does not open a
 * single confirm, a list changed by one letter is refused, a file that moved after the owner looked is left held, and a Refuse
 * (`discard-set`) asks for no passkey at all.
 *
 * The real thing end to end, nothing in between faked: the real kernel routes, Gate's PRODUCTION admission (`GateAdmission`,
 * its `openConfigSetAct`) over Access's REAL step-up service and registry (real WebAuthn ceremonies from a software
 * authenticator), and the kernel's real config writer over an in-memory disk. The files are five projects' settings; the
 * ferret's edit of each loosens "ask before merging" to "always".
 */
import { describe, expect, test } from 'bun:test';
import { ApiError, type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { config, currentActor, currentStanding, runInCall, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { PROJECT_SETTINGS_CONFIG } from '../../../../../plugins/projects/contract/index.ts';
import { toBase64Url } from '../../../../../plugins/access/daemon/lib/proof/binary.ts';
import { stepUpProvider } from '../../../../../plugins/access/daemon/step-up-provider.ts';
import { fixture, phone } from '../../../../../plugins/access/tests/support/daemon/step-up-fixture.ts';
import {
  assertion,
  CREDENTIAL_ID,
  es256Authenticator,
  ORIGIN,
  registration,
} from '../../../../../plugins/access/tests/support/daemon/passkey-authenticator.ts';
import {
  DEFAULT_GATE_CONFIG,
  FULL_DEVICE_GRANTS,
  GateConfigFile,
  type MachineSkippableStepUpAct,
  STEP_UP_ACTS,
} from '../../../contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, holder } from '../../../contract/testing/index.ts';
import { GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';
import { ADMIN, carried, declaredRoute, request, WARDEN } from '../../unit/daemon/support.ts';

const NOW_MS = Date.parse('2026-12-22T12:00:00.000Z');
const PROJECTS = [
  '0b6c9f4e-3a1d-4c52-9e7a-5d2f8a1b6c30',
  '1b6c9f4e-3a1d-4c52-9e7a-5d2f8a1b6c31',
  '2b6c9f4e-3a1d-4c52-9e7a-5d2f8a1b6c32',
  '3b6c9f4e-3a1d-4c52-9e7a-5d2f8a1b6c33',
  '4b6c9f4e-3a1d-4c52-9e7a-5d2f8a1b6c34',
];
const fileOf = (id: string): string => `projects/${id}.yaml`;
const IN_EFFECT = 'consent:\n  merge: ask\n';
const FERRET_EDIT = 'consent:\n  merge: always\n';
const GATE_IN_EFFECT = 'security:\n  stepUpWindowMinutes: 1\n';
const GATE_FERRET_EDIT = 'security:\n  stepUpWindowMinutes: 30\n';

/** `minutes`: the minute of a passkey (0 keeps the one-proof-one-act rows as they were); `gate`: a held loosening of gate.yaml joins the files. */
async function machine(options: { readonly minutes?: number; readonly gate?: boolean } = {}) {
  const access = fixture({ nowMs: NOW_MS, settings: {}, window: { minutes: options.minutes ?? 0 } });
  const authenticator = await es256Authenticator();
  const caller = { device: phone, hostLocal: false };
  expect((await access.service.reopenRegistration({ hostLocal: true }, phone.deviceId)).ok).toBe(true);
  expect((await access.service.registrationOptions(caller, ORIGIN)).ok).toBe(true);
  const made = await registration(authenticator);
  expect(
    (
      await access.service.register(caller, {
        credentialId: toBase64Url(CREDENTIAL_ID),
        clientDataJSON: toBase64Url(made.clientDataJSON),
        attestationObject: toBase64Url(made.attestationObject),
      })
    ).ok,
  ).toBe(true);
  let signCount = 0;
  let touches = 0;
  const signed = async () => {
    const taken = await assertion(authenticator, { auth: { signCount: ++signCount } });
    return {
      credentialId: toBase64Url(CREDENTIAL_ID),
      clientDataJSON: toBase64Url(taken.clientDataJSON),
      authenticatorData: toBase64Url(taken.authenticatorData),
      signature: toBase64Url(taken.signature),
    };
  };
  /** The normal unlock on opening the app: the window every governed device needs, never a fresh proof and never counted. */
  const unlock = async () => {
    expect((await access.service.unlockOptions(caller, ORIGIN)).ok).toBe(true);
    expect((await access.service.unlock(caller, await signed())).ok).toBe(true);
  };
  /** The owner touches the passkey once for `act` (and, for a list, for the subject the daemon named). Counted. */
  const touch = async (act: MachineSkippableStepUpAct = STEP_UP_ACTS.loosenConfig, subject?: string) => {
    touches += 1;
    expect((await access.service.stepUpOptions(caller, ORIGIN, act, subject)).ok).toBe(true);
    expect((await access.service.stepUp(caller, await signed())).ok).toBe(true);
  };

  await unlock();
  const devices = new FakeDeviceProvider();
  devices.enrol(holder(phone.deviceId), FULL_DEVICE_GRANTS, instantFromEpochMs(NOW_MS + 3_600_000));
  const witness = stepUpProvider(() => access.service);
  const gate = new GateAdmission({
    tokens: () => ({ admin: ADMIN, warden: WARDEN }),
    ferrets: () => new FakeFerretBearers(),
    devices: () => devices,
    members: () => undefined,
    policy: () => DEFAULT_GATE_CONFIG,
    remedies: () => undefined,
    stepUps: new FailClosedStepUps(() => witness),
    // the daemon's own clock: a passkey given after a call was admitted never covers it, so this must move with the test's
    now: () => instantFromEpochMs(access.clock.now),
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  });

  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: '/home/fy',
    defs: [
      { plugin: 'projects', def: PROJECT_SETTINGS_CONFIG },
      ...(options.gate === true ? [{ plugin: 'gate', def: GateConfigFile }] : []),
    ],
    fs,
    clock: fixedClock('2026-12-22T12:00:00Z'),
    log: scopedLog(() => {}, 'test'),
    binary: 'fy',
    judge: input =>
      gate.judgeConfigWrite({ ...input, actor: currentActor(), standing: currentStanding() } as never) === 'apply',
  });
  for (const id of PROJECTS) await fs.writeAtomic(`/home/fy/config/${fileOf(id)}`, IN_EFFECT, 0o600);
  if (options.gate === true) await fs.writeAtomic('/home/fy/config/gate.yaml', GATE_IN_EFFECT, 0o600);
  await files.reload();
  for (const waiting of files.writer().held())
    expect(await files.writer().confirm((waiting as { id: string }).id)).toBe(true);
  // The ferret's writes: straight onto the disk, picked up by the next load, each HELD.
  for (const id of PROJECTS) await fs.writeAtomic(`/home/fy/config/${fileOf(id)}`, FERRET_EDIT, 0o600);
  if (options.gate === true) await fs.writeAtomic('/home/fy/config/gate.yaml', GATE_FERRET_EDIT, 0o600);
  await files.reload();
  expect(files.writer().held()).toHaveLength(PROJECTS.length + (options.gate === true ? 1 : 0));

  const handlers = config.configRoutes({
    writer: () => files.writer(),
    admission: () => gate,
    home: '/home/fy',
    binary: 'fy',
  });

  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const route = await declaredRoute(`${method} ${path}`);
    const admitted = request({
      method,
      path,
      device: phone.deviceId,
      appSession: phone.appSession,
      arrival: carried(),
    });
    const decision = gate.admit({ table: 'route', descriptor: route, request: admitted, params: new Map() });
    if (decision.outcome !== 'admitted')
      return {
        status: decision.response.status,
        json: JSON.parse(String(decision.response.body)) as Record<string, any>,
      };
    const served: ApiRequest = {
      ...admitted,
      query: queryFrom([]),
      headers: headersFrom({}),
      arrival: admitted.arrival,
      text: async () => JSON.stringify(body ?? {}),
    };
    try {
      const response = await runInCall({ actor: decision.actor, standing: decision.standing }, () =>
        handlers[`${method} ${path}` as keyof typeof handlers]({ request: served, params: new Map() } as never),
      );
      return { status: response.status, json: JSON.parse(response.body) as Record<string, any> };
    } catch (error) {
      if (error instanceof ApiError) return { status: error.status, json: { code: error.code, error: error.message } };
      throw error;
    }
  };
  const held = () => files.writer().held() as readonly { readonly path: string; readonly etag: string }[];
  const list = () => held().map(item => ({ path: item.path, etag: item.etag }));
  const inEffect = async (id: string): Promise<string> => (await fs.readText(`/home/fy/config/${fileOf(id)}`)) ?? '';
  return { access, files, fs, touch, touches: () => touches, call, held, list, inEffect };
}

describe('point 170: one passkey covers the next minute, through the REAL chain (admission, witness, provider, service)', () => {
  test('a confirm inside the minute of the unlock is 200 with no passkey; the same one after the minute asks', async () => {
    const m = await machine({ minutes: 1 });
    const [first, second] = m.list();
    const inside = await m.call('POST', '/v1/config/confirm', first);
    expect([inside.status, inside.json.confirmed]).toEqual([200, true]);
    expect(m.touches()).toBe(0);
    m.access.clock.now += 61_000;
    const after = await m.call('POST', '/v1/config/confirm', second);
    expect([after.status, after.json.code]).toEqual([403, 'grant_step_up_required']);
    await m.touch();
    expect((await m.call('POST', '/v1/config/confirm', second)).json.confirmed).toBe(true);
    expect(m.touches()).toBe(1);
  });

  test('a list of held files inside the minute is confirmed with no passkey; after it, one touch for the list', async () => {
    const inside = await machine({ minutes: 1 });
    const done = await inside.call('POST', '/v1/config/confirm-set', { items: inside.list() });
    expect([done.status, done.json.count, inside.touches()]).toEqual([200, 5, 0]);
    const late = await machine({ minutes: 1 });
    late.access.clock.now += 61_000;
    const asked = await late.call('POST', '/v1/config/confirm-set', { items: late.list() });
    expect([asked.status, asked.json.code]).toEqual([403, 'grant_step_up_required']);
  });

  test('gate.yaml inside the minute still asks (alone), and in a list it stays held while the others are confirmed', async () => {
    const m = await machine({ minutes: 1, gate: true });
    const gate = m.list().find(item => item.path === 'gate.yaml');
    expect(gate).toBeDefined();
    const alone = await m.call('POST', '/v1/config/confirm', gate);
    expect([alone.status, alone.json.code]).toEqual([403, 'grant_step_up_required']);
    const listed = await m.call('POST', '/v1/config/confirm-set', { items: m.list() });
    expect(listed.status).toBe(200);
    const rows = listed.json.results as { path: string; outcome: string }[];
    expect(rows.find(row => row.path === 'gate.yaml')?.outcome).toBe('alone');
    expect(rows.filter(row => row.outcome === 'confirmed')).toHaveLength(5);
    expect(m.held().map(item => item.path)).toEqual(['gate.yaml']);
    expect(m.touches()).toBe(0);
  });
});

describe('before: every held file asks its own passkey', () => {
  test('five files, five touches', async () => {
    const m = await machine();
    for (const item of m.list()) {
      const asked = await m.call('POST', '/v1/config/confirm', item);
      expect([asked.status, asked.json.code]).toEqual([403, 'grant_step_up_required']);
      await m.touch();
      const confirmed = await m.call('POST', '/v1/config/confirm', item);
      expect(confirmed.json.confirmed).toBe(true);
    }
    expect(m.touches()).toBe(5);
    expect(m.held()).toEqual([]);
  });
});

describe('now: ONE touch for the list, bound to exactly that list', () => {
  test('five files, one touch, all five in effect, nothing left waiting', async () => {
    const m = await machine();
    const items = m.list();
    const asked = await m.call('POST', '/v1/config/confirm-set', { items });
    expect([asked.status, asked.json.code]).toEqual([403, 'grant_step_up_required']);
    const subject = asked.json.demand.subject as string;
    expect(subject.startsWith('confirm-set:v1:')).toBe(true);
    await m.touch(STEP_UP_ACTS.loosenConfig, subject);
    const done = await m.call('POST', '/v1/config/confirm-set', { items });
    expect(done.status).toBe(200);
    expect(done.json.count).toBe(5);
    expect((done.json.results as { outcome: string }[]).every(row => row.outcome === 'confirmed')).toBe(true);
    expect(m.touches()).toBe(1);
    expect(m.held()).toEqual([]);
    expect(await m.inEffect(PROJECTS[0] as string)).toBe(FERRET_EDIT);
  });

  test('a proof for ONE file does not open the list', async () => {
    const m = await machine();
    await m.touch(STEP_UP_ACTS.loosenConfig);
    const refused = await m.call('POST', '/v1/config/confirm-set', { items: m.list() });
    expect([refused.status, refused.json.code]).toEqual([403, 'grant_step_up_required']);
    expect(m.held()).toHaveLength(5);
  });

  test('a proof for the LIST does not open a single confirm', async () => {
    const m = await machine();
    const items = m.list();
    const asked = await m.call('POST', '/v1/config/confirm-set', { items });
    await m.touch(STEP_UP_ACTS.loosenConfig, asked.json.demand.subject as string);
    const single = await m.call('POST', '/v1/config/confirm', items[0]);
    expect([single.status, single.json.code]).toEqual([403, 'grant_step_up_required']);
    expect(m.held()).toHaveLength(5);
  });

  test('a list changed by one file after the touch is refused', async () => {
    const m = await machine();
    const items = m.list();
    const asked = await m.call('POST', '/v1/config/confirm-set', { items });
    await m.touch(STEP_UP_ACTS.loosenConfig, asked.json.demand.subject as string);
    const fewer = await m.call('POST', '/v1/config/confirm-set', { items: items.slice(0, 4) });
    expect([fewer.status, fewer.json.code]).toEqual([403, 'grant_step_up_required']);
    expect(m.held()).toHaveLength(5);
  });

  test('a file that moved after the owner looked is left held; the other four are in effect with the one touch', async () => {
    const m = await machine();
    const looked = m.list();
    const asked = await m.call('POST', '/v1/config/confirm-set', { items: looked });
    await m.touch(STEP_UP_ACTS.loosenConfig, asked.json.demand.subject as string);
    // The ferret writes the first file again after the owner looked: another etag.
    await m.fs.writeAtomic(`/home/fy/config/${fileOf(PROJECTS[0] as string)}`, `${FERRET_EDIT}# again\n`, 0o600);
    await m.files.reload();
    const done = await m.call('POST', '/v1/config/confirm-set', { items: looked });
    expect(done.status).toBe(200);
    const rows = done.json.results as { path: string; outcome: string }[];
    expect(rows.find(row => row.path === fileOf(PROJECTS[0] as string))?.outcome).toBe('changed');
    expect(rows.filter(row => row.outcome === 'confirmed')).toHaveLength(4);
    expect(m.touches()).toBe(1);
    expect(m.held().map(item => item.path)).toEqual([fileOf(PROJECTS[0] as string)]);
  });

  test('the same proof is spent: a second press of the same list asks again', async () => {
    const m = await machine();
    const items = m.list();
    const asked = await m.call('POST', '/v1/config/confirm-set', { items });
    await m.touch(STEP_UP_ACTS.loosenConfig, asked.json.demand.subject as string);
    expect((await m.call('POST', '/v1/config/confirm-set', { items: items.slice(0, 5) })).status).toBe(200);
    // Two more held files: a new list needs a new touch.
    await m.fs.writeAtomic(`/home/fy/config/${fileOf(PROJECTS[1] as string)}`, `${IN_EFFECT}`, 0o600);
    await m.files.reload();
    await m.fs.writeAtomic(`/home/fy/config/${fileOf(PROJECTS[1] as string)}`, FERRET_EDIT, 0o600);
    await m.files.reload();
    const again = await m.call('POST', '/v1/config/confirm-set', { items: m.list() });
    expect([again.status, again.json.code]).toEqual([403, 'grant_step_up_required']);
  });
});

describe('Refuse: the whole list dropped with no passkey at all', () => {
  test('discard-set asks nothing, drops the five, and the earlier versions stay in effect', async () => {
    const m = await machine();
    const done = await m.call('POST', '/v1/config/discard-set', { items: m.list() });
    expect(done.status).toBe(200);
    expect(done.json.count).toBe(5);
    expect(m.touches()).toBe(0);
    expect(m.held()).toEqual([]);
    expect(await m.inEffect(PROJECTS[0] as string)).toBe(IN_EFFECT);
  });
});
