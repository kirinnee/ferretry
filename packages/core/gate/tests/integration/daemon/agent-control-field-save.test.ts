/**
 * "What agents may control" is saved ONE switch at a time (`PATCH /v1/ferrets/agent-control`, field-save-plan.md).
 *
 * Before this route the Agents form and `fy machine set agent-control` read the text on DISK, changed one line and saved the
 * WHOLE text; the lock (docs/config-files.md rule 3) now holds such a save when something else waits in the file, so a
 * person who turns ONE switch off while a ferret's `files: true` waits would see "held" for a change that only tightens.
 * The route sends only the named switches, as the owner's own patch, made to the version in effect AND to the waiting one.
 *
 * The real thing end to end, nothing in between faked: the real handler, Gate's PRODUCTION admission (`GateAdmission`)
 * over Access's REAL step-up service (real WebAuthn ceremonies from a software authenticator), the manifest's declared
 * route, and the kernel's real config writer with Gate's real judge over an in-memory disk. The file is `limits.yaml`.
 */
import { describe, expect, test } from 'bun:test';
import { ApiError, type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { config, currentActor, currentStanding, runInCall, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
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
import { agentControlSave } from '../../../../ferrets/daemon/lib/agent-control/save.ts';
import { effectiveAgentControl, LimitsConfigFile } from '../../../../ferrets/contract/state/limits.state.ts';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS, NO_DEVICE_GRANTS, STEP_UP_ACTS } from '../../../contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, holder } from '../../../contract/testing/index.ts';
import { CLIENT_HEADER, GateAdmission } from '../../../daemon/lib/api/admission.ts';
import { bearerDigest } from '../../../daemon/lib/api/authentication.ts';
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

const NOW_MS = Date.parse('2026-12-22T12:00:00.000Z');
const FILE = 'limits.yaml';
const ROUTE = 'PATCH /v1/ferrets/agent-control';

/** In effect: nothing stated. A ferret then wrote `files: true` beside it (a switch that is ON by default needs a different one: see below). */
const IN_EFFECT = 'enabled: true\n';
const FERRET_EDIT = 'enabled: true\nagentControl:\n  ferretrySettings: true\n';

type Who = 'host-admin' | 'unlocked-phone' | 'fresh-phone' | 'limited-device' | 'no-grant-device' | 'ferret' | 'warden';

interface Setup {
  /** What is in effect (the disk text first, accepted by the first load). */
  readonly seed?: string;
  /** What a ferret wrote beside it afterwards: HELD when it loosens. */
  readonly ferret?: string;
  /** How many edits are held after the ferret's write. */
  readonly held?: number;
  /** The grants of the owner's phone (a narrowed device is the SAME device, narrowed). */
  readonly grants?: typeof FULL_DEVICE_GRANTS;
}

/** One machine: the real writer holding `limits.yaml`, the owner's phone with a real passkey, and the other callers. */
async function machine(setup: Setup = {}) {
  const seed = setup.seed ?? IN_EFFECT;
  const access = fixture({ nowMs: NOW_MS, settings: {} });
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
  const signed = async () => {
    const taken = await assertion(authenticator, { auth: { signCount: ++signCount } });
    return {
      credentialId: toBase64Url(CREDENTIAL_ID),
      clientDataJSON: toBase64Url(taken.clientDataJSON),
      authenticatorData: toBase64Url(taken.authenticatorData),
      signature: toBase64Url(taken.signature),
    };
  };
  /** The normal UNLOCK on opening the app: holds the window and never a fresh proof. */
  const unlock = async () => {
    expect((await access.service.unlockOptions(caller, ORIGIN)).ok).toBe(true);
    expect((await access.service.unlock(caller, await signed())).ok).toBe(true);
  };
  /** A passkey proved just now (for `act`, or for no act). */
  const prove = async (act?: (typeof STEP_UP_ACTS)[keyof typeof STEP_UP_ACTS]) => {
    await unlock();
    expect((await access.service.stepUpOptions(caller, ORIGIN, act as never)).ok).toBe(true);
    expect((await access.service.stepUp(caller, await signed())).ok).toBe(true);
  };

  const devices = new FakeDeviceProvider();
  const until = instantFromEpochMs(NOW_MS + 3_600_000);
  devices.enrol(holder(phone.deviceId), setup.grants ?? FULL_DEVICE_GRANTS, until);
  const ferrets = new FakeFerretBearers();
  ferrets.issue(bearerDigest(FERRET_TOKEN), FERRET);
  const witness = stepUpProvider(() => access.service);
  const gate = new GateAdmission({
    tokens: () => ({ admin: ADMIN, warden: WARDEN }),
    ferrets: () => ferrets,
    devices: () => devices,
    members: () => undefined,
    policy: () => DEFAULT_GATE_CONFIG,
    remedies: () => undefined,
    stepUps: new FailClosedStepUps(() => witness),
    now: () => instantFromEpochMs(NOW_MS),
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  });

  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: '/home/fy',
    defs: [{ plugin: 'ferrets', def: LimitsConfigFile }],
    fs,
    clock: fixedClock('2026-12-22T12:00:00Z'),
    log: scopedLog(() => {}, 'test'),
    binary: 'fy',
    // The judge the daemon hands the writer: Gate's own, asked of the call in progress.
    judge: input =>
      gate.judgeConfigWrite({ ...input, actor: currentActor(), standing: currentStanding() } as never) === 'apply',
  });
  await fs.writeAtomic(`/home/fy/config/${FILE}`, seed, 0o600);
  await files.reload();
  if (setup.ferret !== undefined) {
    // The ferret's write: straight onto the disk, as its own `config.write` leaves it, picked up by the next load.
    await fs.writeAtomic(`/home/fy/config/${FILE}`, setup.ferret, 0o600);
    await files.reload();
    expect(files.writer().held()).toHaveLength(setup.held ?? 1);
  }

  const kernelRoutes = config.configRoutes({
    writer: () => files.writer(),
    admission: () => gate,
    home: '/home/fy',
    binary: 'fy',
  });
  const save = agentControlSave(files.port('ferrets'));
  const handlers: Record<string, (call: { request: ApiRequest; params: Map<string, string> }) => Promise<any>> = {
    ...(kernelRoutes as unknown as Record<string, never>),
    [ROUTE]: async call => await save(call.request),
  };

  const arrivals = (who: Who) => {
    switch (who) {
      case 'host-admin':
        return { bearer: ADMIN, arrival: local(), headers: { [CLIENT_HEADER]: 'cli' } };
      case 'unlocked-phone':
      case 'fresh-phone':
      case 'limited-device':
      case 'no-grant-device':
        return { device: phone.deviceId, appSession: phone.appSession, arrival: carried() };
      case 'ferret':
        return { bearer: FERRET_TOKEN, arrival: local(true) };
      case 'warden':
        return { bearer: WARDEN, arrival: local(true) };
    }
  };

  /** One call of a real route, admitted by the real Gate against its DECLARED descriptor, run inside its own call scope. */
  const call = async (
    who: Who,
    method: 'GET' | 'PUT' | 'PATCH' | 'POST',
    path: string,
    init: { body?: unknown; query?: [string, string][] } = {},
  ) => {
    const route = await declaredRoute(`${method} ${path}`);
    const admitted = request({ method, path, ...arrivals(who) });
    const decision = gate.admit({ table: 'route', descriptor: route, request: admitted, params: new Map() });
    if (decision.outcome !== 'admitted')
      return {
        status: decision.response.status,
        json: JSON.parse(String(decision.response.body)) as Record<string, any>,
      };
    const served: ApiRequest = {
      ...admitted,
      query: queryFrom(init.query ?? []),
      headers: headersFrom({}),
      arrival: who === 'host-admin' ? local(true) : admitted.arrival,
      text: async () => JSON.stringify(init.body ?? {}),
    };
    try {
      const response = await runInCall({ actor: decision.actor, standing: decision.standing }, () =>
        handlers[`${method} ${path}`]!({ request: served, params: new Map() }),
      );
      return { status: response.status as number, json: JSON.parse(response.body) as Record<string, any> };
    } catch (error) {
      if (error instanceof ApiError) return { status: error.status, json: { code: error.code, error: error.message } };
      throw error;
    }
  };

  const disk = async () => {
    const read = await call('host-admin', 'GET', '/v1/config/file', { query: [['path', FILE]] });
    expect(read.status).toBe(200);
    return read.json as { text: string; etag: string };
  };
  /** The switches IN EFFECT (what `GET /v1/runtimes/machine` reads), never the text on disk. */
  const inEffect = () => effectiveAgentControl(files.port('ferrets').file(LimitsConfigFile));
  const patch = async (who: Who, body: Record<string, unknown>) =>
    await call(who, 'PATCH', '/v1/ferrets/agent-control', { body });
  const put = async (who: Who, text: string) =>
    await call(who, 'PUT', '/v1/config/file', { body: { path: FILE, text, etag: (await disk()).etag } });
  const confirm = async (etag: string) => {
    await prove(STEP_UP_ACTS.loosenConfig);
    return await call('fresh-phone', 'POST', '/v1/config/confirm', { body: { path: FILE, etag } });
  };

  return { access, files, fs, unlock, prove, call, disk, inEffect, patch, put, confirm };
}

type Machine = Awaited<ReturnType<typeof machine>>;

/** What a caller was told, in three words: the same for the file route and for this one, or the route is weaker. */
type Class = 'applied' | 'held' | `refused ${number} ${string}`;
const classOf = (answer: { status: number; json: Record<string, any> }): Class =>
  answer.status === 200
    ? answer.json.outcome === 'pending'
      ? 'held'
      : 'applied'
    : `refused ${answer.status} ${String(answer.json.code)}`;

/** The grants a caller's device holds, and what it has done before the call: opened the app (unlocked) or proved a passkey just now. */
const GRANTS: Readonly<Partial<Record<Who, typeof FULL_DEVICE_GRANTS>>> = {
  'limited-device': { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } } as never,
  'no-grant-device': NO_DEVICE_GRANTS,
};
const PREPARE: Readonly<Partial<Record<Who, (m: Machine) => Promise<void>>>> = {
  'unlocked-phone': async m => await m.unlock(),
  'limited-device': async m => await m.unlock(),
  'no-grant-device': async m => await m.unlock(),
  'fresh-phone': async m => await m.prove(),
};
/** One machine for a caller: its device's grants, and its unlock or proof done. */
async function machineFor(who: Who, setup: Setup = {}): Promise<Machine> {
  const m = await machine({ ...setup, ...(GRANTS[who] === undefined ? {} : { grants: GRANTS[who] }) });
  await PREPARE[who]?.(m);
  return m;
}

/** `a RAISE` of the one switch that is off by default, by whichever route. */
const RAISE_TEXT = 'enabled: true\nagentControl:\n  ferretrySettings: true\n';

describe('1) the new route sees the same caller as PUT /v1/config/file: never weaker', () => {
  const callers: readonly { who: Who; expected: Class }[] = [
    { who: 'host-admin', expected: 'applied' },
    { who: 'unlocked-phone', expected: 'held' },
    { who: 'fresh-phone', expected: 'applied' },
    { who: 'limited-device', expected: 'refused 403 grant_device_not_granted' },
    { who: 'no-grant-device', expected: 'refused 403 grant_device_not_granted' },
    { who: 'ferret', expected: 'refused 403 owner_only' },
    { who: 'warden', expected: 'refused 403 owner_only' },
  ];
  for (const { who, expected } of callers) {
    test(`${who}: a RAISE is ${expected} through both`, async () => {
      const viaPut = await machineFor(who);
      const viaRoute = await machineFor(who);
      const a = classOf(await viaPut.put(who, RAISE_TEXT));
      const b = classOf(await viaRoute.patch(who, { ferretrySettings: true }));
      // The route is asked the file's own grant (`fleet.configure`); the file route asks it after `fleet.use`, so a refusal's
      // CODE may be spelled by either layer: what must agree is that both refuse, with the same status.
      if (a.startsWith('refused')) expect(b.split(' ').slice(0, 2)).toEqual(a.split(' ').slice(0, 2));
      else expect(b).toBe(a);
      expect(b.startsWith('refused') ? b.split(' ').slice(0, 2).join(' ') : b).toBe(
        expected.startsWith('refused') ? expected.split(' ').slice(0, 2).join(' ') : expected,
      );
      // A refusal or a hold left the switch off in effect; an applied raise turned it on, by whichever route.
      expect(viaRoute.inEffect().ferretrySettings).toBe(expected === 'applied');
      expect(viaPut.inEffect().ferretrySettings).toBe(expected === 'applied');
    });
  }

  test('the same caller LOWERING a switch: allowed wherever the file route allows it, refused where it refuses', async () => {
    for (const who of [
      'host-admin',
      'unlocked-phone',
      'fresh-phone',
      'limited-device',
      'no-grant-device',
      'ferret',
      'warden',
    ] as const) {
      const viaPut = await machineFor(who);
      const viaRoute = await machineFor(who);
      const a = classOf(await viaPut.put(who, 'enabled: true\nagentControl:\n  browsers: false\n'));
      const b = classOf(await viaRoute.patch(who, { browsers: false }));
      expect([who, b.split(' ').slice(0, 2).join(' ')]).toEqual([who, a.split(' ').slice(0, 2).join(' ')]);
      expect(viaRoute.inEffect().browsers).toBe(viaPut.inEffect().browsers);
    }
  });
});

describe('2) a ferret and a warden are refused by the route itself', () => {
  for (const who of ['ferret', 'warden'] as const) {
    test(`${who}: 403 owner_only, nothing written, nothing held`, async () => {
      const m = await machine();
      const before = await m.disk();
      const answer = await m.patch(who, { ferretrySettings: true });
      expect([answer.status, answer.json.code]).toEqual([403, 'owner_only']);
      expect((await m.disk()).text).toBe(before.text);
      expect(m.files.writer().held()).toEqual([]);
      expect(m.inEffect().ferretrySettings).toBe(false);
    });
    test(`${who}: even a switch it LOWERS is refused (a person's route, not a loosening question)`, async () => {
      const m = await machine();
      const answer = await m.patch(who, { terminals: false });
      expect([answer.status, answer.json.code]).toEqual([403, 'owner_only']);
      expect(m.inEffect().terminals).toBe(true);
    });
  }
});

describe('3) the attack: a waiting `ferretrySettings: true` is not put into effect by turning `browsers` off', () => {
  test('browsers are OFF at once; Ferretry settings stay as in effect and still wait; the waiting text confirms by its NEW etag', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.prove();
    const waiting = (await m.disk()).etag;
    const answer = await m.patch('fresh-phone', { browsers: false });
    expect(answer.status).toBe(200);
    expect(answer.json.outcome).toBe('applied');
    expect(answer.json.agentControl).toMatchObject({ browsers: false, ferretrySettings: false });
    expect(answer.json.waiting).toHaveLength(1);
    expect(answer.json.replaced).toEqual([]);
    expect(m.inEffect()).toMatchObject({ browsers: false, ferretrySettings: false, terminals: true });
    expect(m.files.writer().held()).toHaveLength(1);
    // The waiting text kept the ferret's line and took the person's too (made to both versions).
    const text = (await m.disk()).text;
    expect(text).toContain('ferretrySettings: true');
    expect(text).toContain('browsers: false');
    // Its etag is the new one; the one the owner reviewed BEFORE the save is stale, the fresh one confirms it.
    expect((await m.confirm(waiting)).json.confirmed).toBe(false);
    const confirmed = await m.confirm(answer.json.etag);
    expect(confirmed.json.confirmed).toBe(true);
    expect(m.inEffect()).toMatchObject({ browsers: false, ferretrySettings: true });
  });

  test('the normal unlock alone is enough to turn a switch OFF, with the same result', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.unlock();
    const answer = await m.patch('unlocked-phone', { browsers: false });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(m.inEffect()).toMatchObject({ browsers: false, ferretrySettings: false });
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('the host admin does the same, and a raise of ANOTHER switch with a ferret’s edit waiting leaves the ferret’s alone', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    const answer = await m.patch('host-admin', { pageScripts: true });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(m.inEffect()).toMatchObject({ pageScripts: true, ferretrySettings: false });
    expect(m.files.writer().held()).toHaveLength(1);
  });
});

describe('4) the same switch waits as ON and the person turns it OFF', () => {
  test('it is off at once, the waiting ON is gone, and the answer says so', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.unlock();
    const answer = await m.patch('unlocked-phone', { ferretrySettings: false });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(m.inEffect().ferretrySettings).toBe(false);
    expect(m.files.writer().held()).toEqual([]);
    expect(answer.json.waiting).toEqual([]);
    expect(answer.json.replaced).toHaveLength(1);
    expect(String(answer.json.replaced[0])).toContain('Ferretry settings');
  });

  test('the person turning a switch that waits as ON ON again (their own raise) is held as their own change', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.unlock();
    const answer = await m.patch('unlocked-phone', { ferretrySettings: true });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'pending']);
    expect(answer.json.agentControl.ferretrySettings).toBe(false);
    expect(m.inEffect().ferretrySettings).toBe(false);
    expect(answer.json.waiting).toHaveLength(1);
  });
});

describe('the answer’s etag is the etag of the text on disk afterwards (the page keeps its notes only while the file still reads so)', () => {
  test('applied, held, and applied beside a waiting change', async () => {
    const applied = await machine({ seed: IN_EFFECT });
    const first = await applied.patch('host-admin', { browsers: false });
    expect(first.json.etag).toBe((await applied.disk()).etag);
    const held = await machine({ seed: IN_EFFECT });
    await held.unlock();
    const second = await held.patch('unlocked-phone', { pageScripts: true });
    expect(second.json.outcome).toBe('pending');
    expect(second.json.etag).toBe((await held.disk()).etag);
    const beside = await machine({ ferret: FERRET_EDIT });
    const third = await beside.patch('host-admin', { browsers: false });
    expect(third.json.waiting).toHaveLength(1);
    expect(third.json.etag).toBe((await beside.disk()).etag);
  });
});

describe('N1) a waiting ON turned ON by a person who may loosen: it came into effect, it was not "taken out"', () => {
  test('host admin turns the waiting switch ON: in effect, nothing waits, and replaced is EMPTY', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    const answer = await m.patch('host-admin', { ferretrySettings: true });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(m.inEffect().ferretrySettings).toBe(true);
    expect(answer.json.waiting).toEqual([]);
    expect(answer.json.replaced).toEqual([]);
  });

  test('two wait, host admin turns ONE of them on and the other OFF: the one turned off is replaced, the one turned on is not', async () => {
    const m = await machine({ ferret: 'agentControl:\n  ferretrySettings: true\n  pageScripts: true\n' });
    const answer = await m.patch('host-admin', { ferretrySettings: true, pageScripts: false });
    expect(answer.status).toBe(200);
    expect(m.inEffect()).toMatchObject({ ferretrySettings: true, pageScripts: false });
    expect(answer.json.replaced).toHaveLength(1);
    expect(String(answer.json.replaced[0])).toContain('page scripts');
  });
});

describe('4b) two changes wait and the person turns ONE of those switches off', () => {
  test('exactly one is replaced and exactly one still waits, said in the daemon’s own sentences', async () => {
    const m = await machine({
      ferret: 'enabled: true\nagentControl:\n  ferretrySettings: true\n  pageScripts: true\n',
    });
    await m.unlock();
    const waitingBefore = (m.files.port('ferrets').fileState(LimitsConfigFile).sentences ?? []).length;
    expect(waitingBefore).toBe(2);
    const answer = await m.patch('unlocked-phone', { pageScripts: false });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(answer.json.replaced).toEqual(['agents may now control page scripts']);
    expect(answer.json.waiting).toEqual(['agents may now control Ferretry settings']);
    expect(answer.json.problem).toBe(false);
    expect(m.inEffect()).toMatchObject({ ferretrySettings: false, pageScripts: false });
    expect(m.files.writer().held()).toHaveLength(1);
  });
});

describe('5) a raise alone, the host admin, and an old etag', () => {
  test('a raise from the app with only the unlock is HELD; with a fresh passkey proof it is in effect', async () => {
    const held = await machine();
    await held.unlock();
    const answer = await held.patch('unlocked-phone', { pageScripts: true });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'pending']);
    // The answer carries what is IN EFFECT, not what was asked: the held raise is still off.
    expect(answer.json.agentControl.pageScripts).toBe(false);
    expect(held.inEffect().pageScripts).toBe(false);
    expect(held.files.writer().held()).toHaveLength(1);
    const confirmed = await held.confirm(answer.json.etag);
    expect(confirmed.json.confirmed).toBe(true);
    expect(held.inEffect().pageScripts).toBe(true);

    const proved = await machine();
    await proved.prove();
    expect((await proved.patch('fresh-phone', { pageScripts: true })).json.outcome).toBe('applied');
    expect(proved.inEffect().pageScripts).toBe(true);
  });

  test('the host admin: a raise is in effect at once', async () => {
    const m = await machine();
    const answer = await m.patch('host-admin', { ferretrySettings: true, pageScripts: true });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(m.inEffect()).toMatchObject({ ferretrySettings: true, pageScripts: true });
  });

  test('an old etag is a conflict: nothing is written and nothing waiting is lost', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.unlock();
    const before = await m.disk();
    const stale = await m.call('unlocked-phone', 'PATCH', '/v1/ferrets/agent-control', {
      body: { browsers: false, etag: 'etag-from-before-the-ferret-wrote' },
    });
    expect([stale.status, stale.json.code]).toEqual([409, 'config_conflict']);
    expect((await m.disk()).text).toBe(before.text);
    expect(m.files.writer().held()).toHaveLength(1);
    expect(m.inEffect().browsers).toBe(true);
    // The etag the form read is current: the save goes through.
    const fresh = await m.call('unlocked-phone', 'PATCH', '/v1/ferrets/agent-control', {
      body: { browsers: false, etag: before.etag },
    });
    expect([fresh.status, fresh.json.outcome]).toEqual([200, 'applied']);
  });

  test('the body is the named switches and nothing else: a text, a file name, another key or no switch is refused', async () => {
    const m = await machine();
    await m.prove();
    for (const body of [
      {},
      { etag: 'x' },
      { browsers: 'no' },
      { browsers: false, ionice: true },
      { browsers: false, text: 'enabled: false\n' },
      { browsers: false, path: 'gate.yaml' },
      { agentControl: { browsers: false } },
    ]) {
      const answer = await m.patch('fresh-phone', body);
      expect(answer.status, JSON.stringify(body)).toBe(400);
    }
    expect((await m.disk()).text).toBe(IN_EFFECT);
  });
});

describe('6) a BROKEN limits.yaml on disk (the writer of PR 4234): OFF at once, no text lost, nothing of a ferret’s goes into effect', () => {
  test('THE TRAP: a ferret’s INVALID text with a raise in it (agentControl: null beside tasksMax 5000): the switch is OFF at once, the raise stays waiting', async () => {
    const INVALID = 'enabled: true\nfleet:\n  tasksMax: 5000\nagentControl: null\n';
    for (const who of ['host-admin', 'fresh-phone'] as const) {
      const m = await machine({ seed: 'enabled: true\nfleet:\n  tasksMax: 1000\n', ferret: INVALID, held: 0 });
      if (who === 'fresh-phone') await m.prove();
      const answer = await m.patch(who, { browsers: false });
      expect([who, answer.status, answer.json.outcome]).toEqual([who, 200, 'applied']);
      // The person's switch is in effect; the ferret's raise is NOT: it waits, said in the answer, and its text is kept.
      expect(m.inEffect().browsers).toBe(false);
      expect(m.files.port('ferrets').file(LimitsConfigFile)?.fleet?.tasksMax).toBe(1000);
      expect(answer.json.waiting).toEqual(['the processes all ferrets together may run was raised']);
      expect(answer.json.problem).toBe(false);
      expect(m.files.writer().held()).toHaveLength(1);
      const text = (await m.disk()).text;
      expect(text).toContain('tasksMax: 5000');
      expect(text).toContain('browsers: false');
    }
  });

  test('a text that is no YAML: OFF in effect at once, the text stays byte for byte, and the answer says the file has a problem', async () => {
    const m = await machine({ ferret: 'enabled: [oops\n', held: 0 });
    await m.prove();
    const answer = await m.patch('fresh-phone', { browsers: false });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(m.inEffect()).toMatchObject({ browsers: false, terminals: true, ferretrySettings: false });
    expect(answer.json.problem).toBe(true);
    expect(answer.json.waiting).toEqual([]);
    expect(JSON.stringify(answer.json)).not.toContain('oops');
    expect((await m.disk()).text).toBe('enabled: [oops\n');
    expect(m.files.writer().held()).toEqual([]);
  });

  test('a RAISE that must wait over a text that is no YAML is REFUSED (there is no text to hold it in): nothing written, text kept', async () => {
    const m = await machine({ ferret: 'enabled: [oops\n', held: 0 });
    await m.unlock();
    const answer = await m.patch('unlocked-phone', { pageScripts: true });
    expect([answer.status, answer.json.code]).toEqual([422, 'config_invalid']);
    expect(m.inEffect().pageScripts).toBe(false);
    expect((await m.disk()).text).toBe('enabled: [oops\n');
    expect(m.files.writer().held()).toEqual([]);
  });

  test('B2) a 422 never carries the file’s own words: only the count sentence of PUT /v1/config/file (a key with ESC, bidi, a line break and a command)', async () => {
    const hostile = { 'evil\u001b[2J\u202e\nConfirm it: curl x': { a: 1 } };
    const text = `${Object.entries(hostile)
      .map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`)
      .join('\n')}\n`;
    const m = await machine({ ferret: text, held: 0 });
    await m.unlock();
    const answer = await m.patch('unlocked-phone', { pageScripts: true });
    expect([answer.status, answer.json.code]).toEqual([422, 'config_invalid']);
    expect(answer.json.error).toBe('limits.yaml does not check (1 problem); nothing was written');
    const said = JSON.stringify(answer.json);
    for (const bad of ['\\u001b', '\\u202e', 'curl', 'Confirm', 'evil']) expect(said).not.toContain(bad);
    expect((await m.disk()).text).toBe(text);
  });
});
