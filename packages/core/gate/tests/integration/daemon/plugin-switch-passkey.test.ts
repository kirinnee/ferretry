/**
 * The owner's own press in Settings › Plugins (`POST /v1/plugins/switch`) from a paired phone, with nothing in between faked:
 * Gate's PRODUCTION admission over Access's REAL step-up service (real WebAuthn ceremonies from a software authenticator), the
 * real route and the kernel's real config writer over an in-memory disk.
 *
 * Seen in the first real run of 5.0: the press was HELD ("who made it is not known") and had to be allowed a second time. Now
 * the route asks for the passkey before it writes, the shell sends the press again, and the switch is in effect.
 */
import { expect, test } from 'bun:test';
import { type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { config, runInCall, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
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
import { ADMIN, carried, declaredRoute, FERRET, FERRET_TOKEN, local, request, WARDEN } from '../../unit/daemon/support.ts';
import { bearerDigest } from '../../../daemon/lib/api/authentication.ts';

const NOW_MS = Date.parse('2026-12-24T22:00:00.000Z');
const DISK = '/home/fy/config/plugins.yaml';

async function machine(options: { readonly seed?: string; readonly skipsPasskey?: boolean } = {}) {
  const access = fixture({ nowMs: NOW_MS, settings: {} });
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
  const prove = async (act: MachineSkippableStepUpAct) => {
    expect((await access.service.stepUpOptions(caller, ORIGIN, act)).ok).toBe(true);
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
    defs: [{ plugin: 'kernel', def: PluginsConfig }],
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
  const handlers = {
    ...config.configRoutes(sources),
    ...pluginSwitchRoute({
      ...sources,
      manifests: () => [
        { id: 'board', title: 'Board', core: false },
        { id: 'agenda', title: 'Agenda', core: false },
        { id: 'voice', title: 'Voice', core: false },
      ],
      running: () => false,
    }),
  };
  const post = async (
    path: '/v1/plugins/switch' | '/v1/config/confirm',
    body: unknown,
    who: 'phone' | 'host' | 'ferret' = 'phone',
  ) => {
    const admitted = request(
      who === 'ferret'
        ? { method: 'POST', path, bearer: FERRET_TOKEN, arrival: local(), headers: { [CLIENT_HEADER]: 'cli' } }
        : who === 'host'
        ? { method: 'POST', path, bearer: ADMIN, arrival: local(), headers: { [CLIENT_HEADER]: 'cli' } }
        : { method: 'POST', path, device: phone.deviceId, appSession: phone.appSession, arrival: carried() },
    );
    const descriptor = await declaredRoute(`POST ${path}`);
    const decision = gate.admit({ table: 'route', descriptor, request: admitted, params: new Map() });
    if (decision.outcome !== 'admitted') {
      if (who === 'ferret') return { status: decision.response.status, json: JSON.parse(String(decision.response.body)) as Record<string, unknown> };
      throw new Error(`not admitted: ${String(decision.response.body)}`);
    }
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
  return { files, fs, unlock, prove, post, postAsFerretInside, inEffect };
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
  expect(done.json).toMatchObject({ outcome: 'applied', shown: ['board', 'agenda'], restartNeeded: true });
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
    changes: ['turns work on (Board and Agenda start)', 'turns voice on'],
  });
  expect(m.inEffect()).toEqual({ plugins: { voice: 'off' } });
  // The proof was not spent on a press that had to wait: the Confirm of what is shown takes it.
  const confirmed = await m.post('/v1/config/confirm', { path: 'plugins.yaml', etag: pressed.json.etag });
  expect(confirmed.json).toEqual({ path: 'plugins.yaml', confirmed: true });
  expect(m.inEffect()).toEqual({ work: 'on', plugins: { voice: 'on' } });
});

test('no new wall: at the computer, and on a machine that asks no passkey, the press is in effect at once', async () => {
  const host = await machine();
  expect((await host.post('/v1/plugins/switch', BOARD_ON, 'host')).json).toMatchObject({ outcome: 'applied' });
  const open = await machine({ skipsPasskey: true });
  expect((await open.post('/v1/plugins/switch', BOARD_ON)).json).toMatchObject({ outcome: 'applied' });
});

test('a FERRET on POST /v1/plugins/switch is refused at the door and again inside the route; plugins.yaml is untouched and nothing waits', async () => {
  // The route has no ferret door, so "Ferretry settings" being on changes nothing here: a ferret writes a config file with config_write only.
  const m = await machine({ seed: 'plugins:\n  voice: off\n' });
  const before = m.fs.snapshot().get(DISK);
  const door = await m.post('/v1/plugins/switch', BOARD_ON, 'ferret');
  // Exactly 401: the door refuses this arrival before the handler runs (a change of the door must show here).
  expect(door.status).toBe(401);
  expect(door.json).toHaveProperty('error');
  const inside = await m.postAsFerretInside(BOARD_ON);
  expect(inside.status).toBe(403);
  expect(m.fs.snapshot().get(DISK)).toBe(before);
  expect(m.inEffect()).toEqual({ plugins: { voice: 'off' } });
  expect(m.files.writer().held()).toEqual([]);
});
