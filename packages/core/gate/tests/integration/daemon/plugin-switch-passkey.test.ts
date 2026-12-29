/**
 * The owner's own press in Settings › Plugins (`POST /v1/plugins/switch`) from a paired phone, with nothing in between faked:
 * Gate's PRODUCTION admission over Access's REAL step-up service (real WebAuthn ceremonies from a software authenticator), the
 * real route and the kernel's real config writer over an in-memory disk.
 *
 * Seen in the first real run of 5.0: the press was HELD ("who made it is not known") and had to be allowed a second time. Now
 * the route asks for the passkey before it writes, the shell sends the press again, and the switch is in effect.
 */
import { expect, test } from 'bun:test';
import { type ApiRequest, defineConfig, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { config, runInCall, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { z } from 'zod';
import { instantFromEpochMs } from '@ferretry/std';
import { ferretAsks } from '../../../../kernel/host/config/ferret-asks.ts';
import { memoryFerretAsks } from '../../../../kernel/host/config/ferret-asks-state.ts';
import { memoryFerretUndo } from '../../../../kernel/host/config/ferret-undo-state.ts';
import { pluginSwitchRoute } from '../../../../kernel/host/config/plugin-switch-route.ts';
import { PluginsConfig } from '../../../../kernel/plugin.ts';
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
  type MachineSkippableStepUpAct,
  STEP_UP_ACTS,
} from '../../../contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, holder } from '../../../contract/testing/index.ts';
import { CLIENT_HEADER, GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../daemon/lib/step-up/witness.ts';
import {
  ADMIN,
  carried,
  declaredRoute,
  FERRET,
  FERRET_TOKEN,
  local,
  request,
  WARDEN,
} from '../../unit/daemon/support.ts';
import { bearerDigest } from '../../../daemon/lib/api/authentication.ts';

/** A settings file a ferret may ask about, in small. */
const LIMITS = defineConfig({
  file: 'limits.yaml',
  schema: z.strictObject({ size: z.number().optional() }),
  axis: 'configure',
  loosens: () => [],
});

const NOW_MS = Date.parse('2026-12-24T22:00:00.000Z');
const DISK = '/home/fy/config/plugins.yaml';

async function machine(options: { readonly seed?: string; readonly skipsPasskey?: boolean } = {}) {
  const access = fixture({ window: { minutes: 0 }, nowMs: NOW_MS, settings: {} });
  const authenticator = await es256Authenticator();
  const caller = { device: phone, hostLocal: false };
  expect((await access.service.reopenRegistration({ hostLocal: true }, phone.deviceId)).ok).toBe(true);
  expect((await access.service.registrationOptions(caller, ORIGIN)).ok).toBe(true);
  const made = await registration(authenticator);
  const registered = await access.service.register(caller, {
    credentialId: toBase64Url(CREDENTIAL_ID),
    clientDataJSON: toBase64Url(made.clientDataJSON),
    attestationObject: toBase64Url(made.attestationObject),
  });
  expect(registered.ok).toBe(true);
  let signCount = 0;
  const signed = async () => {
    const taken = await assertion(authenticator, { auth: { signCount: ++signCount } });
    return {
      credentialId: toBase64Url(CREDENTIAL_ID),
      clientDataJSON: toBase64Url(taken.clientDataJSON),
      authenticatorData: toBase64Url(taken.authenticatorData),
      signature: toBase64Url(taken.signature),
    };
  };
  const unlock = async () => {
    expect((await access.service.unlockOptions(caller, ORIGIN)).ok).toBe(true);
    expect((await access.service.unlock(caller, await signed())).ok).toBe(true);
  };
  const prove = async (act: MachineSkippableStepUpAct, subject?: string) => {
    expect((await access.service.stepUpOptions(caller, ORIGIN, act, subject)).ok).toBe(true);
    expect((await access.service.stepUp(caller, await signed())).ok).toBe(true);
  };
  const devices = new FakeDeviceProvider();
  const ferrets = new FakeFerretBearers();
  ferrets.issue(bearerDigest(FERRET_TOKEN), FERRET);
  devices.enrol(holder(phone.deviceId), FULL_DEVICE_GRANTS, instantFromEpochMs(NOW_MS + 3_600_000));
  const witness = stepUpProvider(() => access.service);
  const gate = new GateAdmission({
    tokens: () => ({ admin: ADMIN, warden: WARDEN }),
    ferrets: () => ferrets,
    devices: () => devices,
    members: () => undefined,
    policy: () => DEFAULT_GATE_CONFIG,
    remedies: () => undefined,
    stepUps: new FailClosedStepUps(() => witness, options.skipsPasskey === true),
    now: () => instantFromEpochMs(NOW_MS),
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  });
  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: '/home/fy',
    defs: [
      { plugin: 'kernel', def: PluginsConfig },
      { plugin: 'ferrets', def: LIMITS },
    ],
    fs,
    clock: fixedClock('2026-12-24T22:00:00Z'),
    log: scopedLog(() => {}, 'test'),
    binary: 'fy',
  });
  if (options.seed !== undefined) await fs.writeAtomic(DISK, options.seed, 0o600);
  await files.reload();
  const sources = {
    writer: () => files.writer(),
    admission: () => gate,
    home: '/home/fy',
    binary: 'fy',
  };
  const switching = {
    ...sources,
    manifests: () => [
      { id: 'board', title: 'Board', core: false },
      { id: 'agenda', title: 'Agenda', core: false },
      { id: 'voice', title: 'Voice', core: false },
    ],
    running: () => false,
    memoryBytes: async () => 64 * 1024 ** 3,
  };
  const asks = ferretAsks({
    ...switching,
    store: memoryFerretAsks(),
    undoStore: memoryFerretUndo(),
    asks: () => undefined,
    ferrets: () => undefined,
    nowMs: () => NOW_MS,
    after: () => () => undefined,
    changed: () => undefined,
    onFile: () => () => undefined,
    log: scopedLog(() => {}, 'test'),
  });
  const handlers = {
    ...config.configRoutes(sources),
    ...pluginSwitchRoute(switching),
    'POST /v1/config/asks/answer': async (call: { readonly request: ApiRequest }) =>
      await asks.answer(JSON.parse(await call.request.text())),
  };
  /** The asks as the phone reads them: Gate's own judge says which files it may read. */
  const listed = async () => {
    const admitted = request({
      method: 'GET',
      path: '/v1/config/asks',
      device: phone.deviceId,
      appSession: phone.appSession,
      arrival: carried(),
    });
    const descriptor = await declaredRoute('GET /v1/config/asks');
    const decision = gate.admit({ table: 'route', descriptor, request: admitted, params: new Map() });
    if (decision.outcome !== 'admitted') throw new Error(`not admitted: ${String(decision.response.body)}`);
    return await runInCall({ actor: decision.actor, standing: decision.standing }, () => asks.list());
  };
  const post = async (
    path: '/v1/plugins/switch' | '/v1/config/confirm' | '/v1/config/asks/answer',
    body: unknown,
    who: 'phone' | 'host' = 'phone',
  ) => {
    const admitted = request(
      who === 'host'
        ? { method: 'POST', path, bearer: ADMIN, arrival: local(), headers: { [CLIENT_HEADER]: 'cli' } }
        : { method: 'POST', path, device: phone.deviceId, appSession: phone.appSession, arrival: carried() },
    );
    const descriptor = await declaredRoute(`POST ${path}`);
    const decision = gate.admit({ table: 'route', descriptor, request: admitted, params: new Map() });
    if (decision.outcome !== 'admitted') throw new Error(`not admitted: ${String(decision.response.body)}`);
    const served: ApiRequest = {
      ...admitted,
      query: queryFrom([]),
      headers: headersFrom({}),
      arrival: who === 'host' ? local(true) : admitted.arrival,
      text: async () => JSON.stringify(body),
    };
    const response = await runInCall({ actor: decision.actor, standing: decision.standing }, () =>
      handlers[`POST ${path}`]({ request: served, params: new Map() } as never),
    );
    return { status: response.status, json: JSON.parse(response.body) as Record<string, unknown> };
  };
  // The same press as a ferret's call that Gate did NOT turn away at the door: the route's own judge still refuses it.
  const postAsFerretInside = async (body: unknown) => {
    const served: ApiRequest = {
      ...request({ method: 'POST', path: '/v1/plugins/switch', bearer: FERRET_TOKEN, arrival: local() }),
      query: queryFrom([]),
      headers: headersFrom({}),
      text: async () => JSON.stringify(body),
    };
    const response = await runInCall({ actor: 'ferret', standing: {} as never }, () =>
      handlers['POST /v1/plugins/switch']({ request: served, params: new Map() } as never),
    );
    return { status: response.status, json: JSON.parse(response.body) as Record<string, unknown> };
  };
  const inEffect = () => files.port('kernel').file(PluginsConfig);
  return { files, fs, unlock, prove, post, postAsFerretInside, inEffect, asks, listed };
}

const BOARD_ON = { id: 'board', to: 'on' } as const;

test('an unlocked phone turns the Board on: asked for the passkey of THAT act, and the same press is then in effect', async () => {
  const m = await machine();
  await m.unlock();
  const asked = await m.post('/v1/plugins/switch', BOARD_ON);
  expect(asked.status).toBe(403);
  expect(asked.json).toMatchObject({
    code: 'grant_step_up_required',
    demand: { capability: 'fleet', axis: 'configure', act: STEP_UP_ACTS.loosenConfig },
  });
  expect(m.fs.snapshot().has(DISK)).toBe(false);
  expect(m.files.writer().held()).toEqual([]);

  await m.prove(STEP_UP_ACTS.loosenConfig);
  const done = await m.post('/v1/plugins/switch', BOARD_ON);
  expect(done.json).toMatchObject({ outcome: 'applied', shown: ['board'], restartNeeded: true });
  expect(m.inEffect()?.work).toBe('on');
  expect(m.files.writer().held()).toEqual([]);

  // One passkey is one switch: the next one asks again.
  await m.post('/v1/plugins/switch', { id: 'voice', to: 'off' });
  expect((await m.post('/v1/plugins/switch', { id: 'voice', to: 'on' })).status).toBe(403);
});

test('a line somebody else left waiting never rides on the passkey of the press: held whole until all of it is confirmed', async () => {
  const m = await machine({ seed: 'plugins:\n  voice: off\n' });
  // The file is edited by hand (or by a ferret's shell): held, as before.
  await m.fs.writeAtomic(DISK, 'plugins:\n  voice: on\n', 0o600);
  await m.files.reload();
  expect(m.files.writer().held()).toHaveLength(1);
  await m.unlock();
  await m.prove(STEP_UP_ACTS.loosenConfig);
  const pressed = await m.post('/v1/plugins/switch', BOARD_ON);
  expect(pressed.json).toMatchObject({
    outcome: 'pending',
    changes: ['turns work on (Board starts)', 'turns voice on'],
  });
  expect(m.inEffect()).toEqual({ plugins: { voice: 'off' } });
  // The proof was not spent on a press that had to wait: the Confirm of what is shown takes it.
  const confirmed = await m.post('/v1/config/confirm', { path: 'plugins.yaml', etag: pressed.json.etag });
  expect(confirmed.json).toEqual({ path: 'plugins.yaml', confirmed: true });
  expect(m.inEffect()).toEqual({ work: 'on', plugins: { agenda: 'off', topics: 'off', voice: 'on' } });
});

test('no new wall: at the computer, and on a machine that asks no passkey, the press is in effect at once', async () => {
  const host = await machine();
  expect((await host.post('/v1/plugins/switch', BOARD_ON, 'host')).json).toMatchObject({ outcome: 'applied' });
  const open = await machine({ skipsPasskey: true });
  expect((await open.post('/v1/plugins/switch', BOARD_ON)).json).toMatchObject({ outcome: 'applied' });
});

test('a FERRET that reaches POST /v1/plugins/switch is refused by the route’s own judge (Gate’s real one); plugins.yaml is untouched and nothing waits', async () => {
  // The route has no ferret door, so "Ferretry settings" being on changes nothing here: a ferret writes a config file with config_write only.
  const m = await machine({ seed: 'plugins:\n  voice: off\n' });
  const before = m.fs.snapshot().get(DISK);
  // The call is handed to the route as a ferret's, past the door: what refuses it is `access.judge(target, 'write')` in the route.
  const inside = await m.postAsFerretInside(BOARD_ON);
  expect(inside.status).toBe(403);
  expect(m.fs.snapshot().get(DISK)).toBe(before);
  expect(m.inEffect()).toEqual({ plugins: { voice: 'off' } });
  expect(m.files.writer().held()).toEqual([]);
});

test('the yes to a FERRET’S ask takes the passkey of the switch, for off as for on, and one passkey is one yes', async () => {
  const m = await machine({ seed: 'plugins:\n  voice: off\n' });
  await m.unlock();
  const answer = async (to: 'on' | 'off', word: 'yes' | 'no' = 'yes') => {
    const [ask] = await m.asks.list();
    expect(ask).toMatchObject({ phase: 'open', to });
    return await m.post('/v1/config/asks/answer', { id: ask?.id, etag: ask?.etag, answer: word });
  };
  await m.asks.ask({ ids: ['voice'], to: 'on', why: 'I read my answers aloud' }, FERRET);
  expect(m.fs.snapshot().get(DISK)).toBe('plugins:\n  voice: off\n');
  const asked = await answer('on');
  expect(asked.status).toBe(403);
  expect(asked.json).toMatchObject({
    code: 'grant_step_up_required',
    demand: { capability: 'fleet', axis: 'configure', act: STEP_UP_ACTS.loosenConfig },
  });
  expect(m.inEffect()).toEqual({ plugins: { voice: 'off' } });
  await m.prove(STEP_UP_ACTS.loosenConfig);
  expect((await answer('on')).json).toMatchObject({ outcome: 'allowed' });
  expect(m.inEffect()).toEqual({ plugins: { voice: 'on' } });
  expect(m.files.writer().held()).toEqual([]);
});

test('an ask to turn one OFF waits for a passkey too, where the person’s own switch would not; a No wants none', async () => {
  const m = await machine({ seed: 'plugins:\n  voice: on\n' });
  await m.unlock();
  await m.asks.ask({ ids: ['voice'], to: 'off', why: 'Nobody listens' }, FERRET);
  const [ask] = await m.asks.list();
  const body = { id: ask?.id, etag: ask?.etag };
  const yes = await m.post('/v1/config/asks/answer', { ...body, answer: 'yes' });
  expect(yes).toMatchObject({ status: 403, json: { code: 'grant_step_up_required' } });
  expect(m.inEffect()).toEqual({ plugins: { voice: 'on' } });
  expect((await m.post('/v1/config/asks/answer', { ...body, answer: 'no' })).json).toMatchObject({
    outcome: 'refused',
  });
  expect(m.inEffect()).toEqual({ plugins: { voice: 'on' } });
});

test('the yes to SETTINGS a ferret asks for takes a passkey proved for exactly that ask: not a loose one, not one for another card', async () => {
  const m = await machine();
  await m.unlock();
  const limits = () => m.files.port('ferrets').file(LIMITS);
  const ask = async (size: number) =>
    await m.asks.askSettings(
      { changes: [{ path: 'limits.yaml', key: ['size'], value: size }], why: 'More room' },
      FERRET,
    );
  const yes = async () => {
    const open = (await m.listed()).find(each => each.phase === 'open');
    return await m.post('/v1/config/asks/answer', { id: open?.id, etag: open?.etag, answer: 'yes' });
  };
  await ask(4);
  const asked = await yes();
  expect(asked).toMatchObject({ status: 403, json: { code: 'grant_step_up_required' } });
  const { subject } = (asked.json as { demand: { subject: string } }).demand;
  expect(subject).toMatch(/^ferret-ask:v1:/u);
  // It loosens nothing, and still nothing is written without the passkey.
  expect(limits()?.size).toBeUndefined();
  await m.prove(STEP_UP_ACTS.loosenConfig);
  expect((await yes()).status).toBe(403);
  await m.prove(STEP_UP_ACTS.loosenConfig, 'ferret-ask:v1:another');
  expect((await yes()).status).toBe(403);
  expect(limits()?.size).toBeUndefined();
  await m.prove(STEP_UP_ACTS.loosenConfig, subject);
  expect((await yes()).json).toMatchObject({ outcome: 'allowed', restartNeeded: false });
  expect(limits()?.size).toBe(4);
  // Spent: the next ask wants its own.
  await ask(5);
  expect((await yes()).status).toBe(403);
  expect(limits()?.size).toBe(4);
});
