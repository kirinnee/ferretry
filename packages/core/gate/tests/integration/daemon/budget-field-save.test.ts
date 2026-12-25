/**
 * A login's budget is saved ONE LOGIN at a time (`PATCH /v1/usage/budget`, field-save-plan.md), the time zone as its own call.
 *
 * Before this route the budget editor and `fy login budget` read the text on DISK, changed one entry and saved the WHOLE
 * text; the lock (docs/config-files.md rule 3) holds such a save when something else waits in the file, so a person who
 * lowers ONE login's budget while a ferret's raise for ANOTHER login waits would see "held" for a change that only tightens.
 * The route sends only the named login's whole entry (or only the zone), as the owner's own patch, made to the version in
 * effect AND to the waiting one: a login nobody named never moves; the SAME login's waiting change is replaced by the
 * person's newer word (decided by jamila, Dec 22), and the answer says so.
 *
 * The real thing end to end, nothing in between faked: the real handler, Gate's PRODUCTION admission (`GateAdmission`)
 * over Access's REAL step-up service (real WebAuthn ceremonies from a software authenticator), the manifest's declared
 * route, and the kernel's real config writer with Gate's real judge over an in-memory disk. The file is `usage.yaml`.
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
import { budgetSave } from '../../../../../plugins/usage/daemon/lib/budget-save.ts';
import { USAGE_CONFIG } from '../../../../../plugins/usage/contract/config.ts';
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
const FILE = 'usage.yaml';
const ROUTE = 'PATCH /v1/usage/budget';

/** In effect: two logins with a budget. A ferret then raised alpha's weekly hard limit beside it (a loosening: held). */
const IN_EFFECT =
  'budgets:\n  alpha:\n    daily: { trigger: 10, hard: 20 }\n    weekly: { trigger: 50, hard: 100 }\n  beta:\n    daily: { trigger: 5, hard: 8 }\n';
const FERRET_EDIT = IN_EFFECT.replace('hard: 100', 'hard: 500');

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
    defs: [{ plugin: 'usage', def: USAGE_CONFIG }],
    fs,
    clock: fixedClock('2026-12-22T12:00:00Z'),
    log: scopedLog(() => {}, 'test'),
    binary: 'fy',
    // The judge the daemon hands the writer: Gate's own, asked of the call in progress.
    judge: config.configWriteJudge(() => gate),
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
  const save = budgetSave(files.port('usage'));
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
  /** The budgets and the zone IN EFFECT (what the daemon meters by), never the text on disk. */
  const inEffect = () => files.port('usage').file(USAGE_CONFIG) ?? {};
  /** The etag is REQUIRED by the route: a body that names none carries the disk's etag as read now. */
  const patch = async (who: Who, body: Record<string, unknown>) =>
    await call(who, 'PATCH', '/v1/usage/budget', { body: { ...body, etag: body['etag'] ?? (await disk()).etag } });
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

const ALPHA_DAILY_LOWER = { daily: { trigger: 5, hard: 10 }, weekly: { trigger: 50, hard: 100 } };
const BETA_DAILY_LOWER = { daily: { trigger: 2, hard: 4 } };
/** A raise of beta's daily limit, by whichever route (the whole text for the file route). */
const BETA_RAISE_BODY = { login: 'beta', budget: { daily: { trigger: 5, hard: 80 } } };
const BETA_RAISE_TEXT = IN_EFFECT.replace(
  'beta:\n    daily: { trigger: 5, hard: 8 }',
  'beta:\n    daily: { trigger: 5, hard: 80 }',
);
const BETA_LOWER_TEXT = IN_EFFECT.replace(
  'beta:\n    daily: { trigger: 5, hard: 8 }',
  'beta:\n    daily: { trigger: 2, hard: 4 }',
);
const betaHard = (m: Machine): number | undefined => (m.inEffect() as any).budgets?.beta?.daily?.hard;

describe('1) the new route sees the same caller as PUT /v1/config/file: never weaker', () => {
  // `route`: what this route answers where it differs. It asks for the passkey BEFORE it writes; the file route writes and holds.
  const callers: readonly { who: Who; expected: Class; route?: Class }[] = [
    { who: 'host-admin', expected: 'applied' },
    { who: 'unlocked-phone', expected: 'held', route: 'refused 403 grant_step_up_required' },
    { who: 'fresh-phone', expected: 'applied' },
    { who: 'limited-device', expected: 'refused 403 grant_device_not_granted' },
    { who: 'no-grant-device', expected: 'refused 403 grant_device_not_granted' },
    { who: 'ferret', expected: 'refused 403 owner_only' },
    { who: 'warden', expected: 'refused 403 owner_only' },
  ];
  for (const { who, expected, route } of callers) {
    test(`${who}: a RAISE is ${expected} through the file route, ${route ?? 'the same'} here`, async () => {
      const viaPut = await machineFor(who);
      const viaRoute = await machineFor(who);
      const a = classOf(await viaPut.put(who, BETA_RAISE_TEXT));
      const b = classOf(await viaRoute.patch(who, BETA_RAISE_BODY));
      if (a.startsWith('refused')) expect(b.split(' ').slice(0, 2)).toEqual(a.split(' ').slice(0, 2));
      else if (route === undefined) expect(b).toBe(a);
      if (route !== undefined) {
        expect([a, b]).toEqual([expected, route]);
        // Asked with the file untouched: nothing was written, so nothing waits.
        expect(viaRoute.files.writer().held()).toEqual([]);
      } else
        expect(b.startsWith('refused') ? b.split(' ').slice(0, 2).join(' ') : b).toBe(
          expected.startsWith('refused') ? expected.split(' ').slice(0, 2).join(' ') : expected,
        );
      expect(betaHard(viaRoute)).toBe(expected === 'applied' ? 80 : 8);
      expect(betaHard(viaPut)).toBe(expected === 'applied' ? 80 : 8);
    });
  }

  test('the same caller LOWERING: allowed wherever the file route allows it, refused where it refuses', async () => {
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
      const a = classOf(await viaPut.put(who, BETA_LOWER_TEXT));
      const b = classOf(await viaRoute.patch(who, { login: 'beta', budget: BETA_DAILY_LOWER }));
      expect([who, b.split(' ').slice(0, 2).join(' ')]).toEqual([who, a.split(' ').slice(0, 2).join(' ')]);
      expect(betaHard(viaRoute)).toBe(betaHard(viaPut));
    }
  });
});

describe('1b) budget saves run one at a time, and each is judged as ITS OWN caller', () => {
  for (const [first, second, firstWants, secondWants] of [
    ['host-admin', 'unlocked-phone', 'applied', 'refused 403 grant_step_up_required'],
    ['unlocked-phone', 'host-admin', 'refused 403 grant_step_up_required', 'applied'],
  ] as const)
    test(`${first} then ${second}, started together on one etag: the first is ${firstWants}, the second is judged as itself: ${secondWants}`, async () => {
      const m = await machineFor('unlocked-phone');
      const [a, b] = await Promise.all([
        m.patch(first, { login: 'beta', budget: { daily: { trigger: 5, hard: 80 } } }),
        m.patch(second, {
          login: 'alpha',
          budget: { daily: { trigger: 10, hard: 90 }, weekly: { trigger: 50, hard: 100 } },
        }),
      ]);
      // The etag is required, so a save over one that was written is a conflict, never the other's verdict; a save that was only
      // asked for its passkey wrote nothing, so the other one goes through.
      expect([classOf(a), classOf(b)]).toEqual([
        firstWants,
        first === 'host-admin' ? 'refused 409 config_conflict' : 'applied',
      ]);
      const again = await m.patch(second, {
        login: 'alpha',
        budget: { daily: { trigger: 10, hard: 90 }, weekly: { trigger: 50, hard: 100 } },
      });
      expect(classOf(again)).toBe(secondWants);
    });

  for (const order of ['limited-device first', 'host-admin first'] as const)
    test(`a limited device queued behind (or before) the host admin is refused as itself, the admin is applied: ${order}`, async () => {
      const m = await machineFor('limited-device');
      const limited = () => m.patch('limited-device', BETA_RAISE_BODY);
      const admin = () => m.patch('host-admin', { login: 'alpha', budget: ALPHA_DAILY_LOWER });
      const answers =
        order === 'limited-device first'
          ? await Promise.all([limited(), admin()])
          : await Promise.all([admin(), limited()]);
      const limitedAnswer = answers[order === 'limited-device first' ? 0 : 1];
      const adminAnswer = answers[order === 'limited-device first' ? 1 : 0];
      if (limitedAnswer === undefined || adminAnswer === undefined) throw new Error('a save was not answered');
      expect(classOf(limitedAnswer)).toBe('refused 403 grant_device_not_granted');
      expect(classOf(adminAnswer)).toBe('applied');
    });
});

describe('2) a ferret and a warden are refused by the route itself', () => {
  for (const who of ['ferret', 'warden'] as const) {
    test(`${who}: 403 owner_only, nothing written, nothing held`, async () => {
      const m = await machine();
      const before = await m.disk();
      const answer = await m.patch(who, BETA_RAISE_BODY);
      expect([answer.status, answer.json.code]).toEqual([403, 'owner_only']);
      expect((await m.disk()).text).toBe(before.text);
      expect(m.files.writer().held()).toEqual([]);
      expect(betaHard(m)).toBe(8);
    });
    test(`${who}: even a budget it LOWERS, and the time zone, are refused`, async () => {
      const m = await machine();
      for (const body of [
        { login: 'beta', budget: BETA_DAILY_LOWER },
        { timeZone: 'UTC' },
        { login: 'beta', budget: null },
      ]) {
        const answer = await m.patch(who, body);
        expect([answer.status, answer.json.code]).toEqual([403, 'owner_only']);
      }
      expect(betaHard(m)).toBe(8);
    });
  }
});

describe('3) the attack: a waiting raise for alpha is not put into effect by lowering beta', () => {
  test('beta is lower AT ONCE; alpha is as in effect and still waits; the waiting text confirms by its NEW etag', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.prove();
    const waiting = (await m.disk()).etag;
    const answer = await m.patch('fresh-phone', { login: 'beta', budget: BETA_DAILY_LOWER });
    expect(answer.status).toBe(200);
    expect(answer.json.outcome).toBe('applied');
    expect(answer.json.budgets.beta).toEqual(BETA_DAILY_LOWER);
    expect(answer.json.budgets.alpha.weekly.hard).toBe(100);
    expect(answer.json.waiting).toHaveLength(1);
    expect(answer.json.replaced).toEqual([]);
    expect((m.inEffect() as any).budgets.alpha.weekly.hard).toBe(100);
    expect(m.files.writer().held()).toHaveLength(1);
    const text = (await m.disk()).text;
    expect(text).toContain('hard: 500');
    // The waiting text took the person's beta too, so it has a NEW etag: the one read before the save confirms nothing.
    expect((await m.confirm(waiting)).json.confirmed).toBe(false);
    expect((await m.confirm(answer.json.etag)).json.confirmed).toBe(true);
    expect((m.inEffect() as any).budgets.alpha.weekly.hard).toBe(500);
    expect((m.inEffect() as any).budgets.beta).toEqual(BETA_DAILY_LOWER);
  });

  test('the normal unlock alone is enough to LOWER a budget, with the same result', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.unlock();
    const answer = await m.patch('unlocked-phone', { login: 'beta', budget: BETA_DAILY_LOWER });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect((m.inEffect() as any).budgets.alpha.weekly.hard).toBe(100);
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('the host admin raising ANOTHER login leaves the ferret’s waiting raise alone', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    const answer = await m.patch('host-admin', BETA_RAISE_BODY);
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(betaHard(m)).toBe(80);
    expect((m.inEffect() as any).budgets.alpha.weekly.hard).toBe(100);
    expect(m.files.writer().held()).toHaveLength(1);
  });
});

describe('4) the SAME login waits (decided by jamila: the person’s own budget for that login wins and replaces it)', () => {
  test('daily is LOWERED while a weekly raise waits: daily lower at once, weekly as in effect, nothing raised, the waiting raise is gone and said', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.unlock();
    // The form starts from the version IN EFFECT and sends alpha's whole entry with only the daily changed.
    const answer = await m.patch('unlocked-phone', { login: 'alpha', budget: ALPHA_DAILY_LOWER });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect((m.inEffect() as any).budgets.alpha).toEqual(ALPHA_DAILY_LOWER);
    expect(answer.json.waiting).toEqual([]);
    expect(answer.json.replaced).toEqual([
      'Login alpha: everything on it stops once $500.00 a week is spent (was $100.00)',
    ]);
    expect(m.files.writer().held()).toEqual([]);
    expect((await m.disk()).text).not.toContain('hard: 500');
  });

  test('the host admin saves the SAME raise that waits: it comes INTO effect with this save, so it is not “replaced” (nothing was taken out)', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    const answer = await m.patch('host-admin', {
      login: 'alpha',
      budget: { daily: { trigger: 10, hard: 20 }, weekly: { trigger: 50, hard: 500 } },
    });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect((m.inEffect() as any).budgets.alpha.weekly.hard).toBe(500);
    expect(answer.json.waiting).toEqual([]);
    expect(answer.json.replaced).toEqual([]);
    expect(m.files.writer().held()).toEqual([]);
  });

  test('a person’s own RAISE for the login that waits asks for THEIR passkey, then is in effect alone; the ferret’s is gone', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.unlock();
    const raise = {
      login: 'alpha',
      budget: { daily: { trigger: 10, hard: 20 }, weekly: { trigger: 50, hard: 150 } },
    };
    const asked = await m.patch('unlocked-phone', raise);
    expect([asked.status, asked.json.code]).toEqual([403, 'grant_step_up_required']);
    expect((m.inEffect() as any).budgets.alpha.weekly.hard).toBe(100);
    // Nothing moved: the ferret's raise waits as it did.
    expect((await m.disk()).text).toBe(FERRET_EDIT);
    await m.prove(STEP_UP_ACTS.loosenConfig);
    const answer = await m.patch('fresh-phone', raise);
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect((m.inEffect() as any).budgets.alpha.weekly.hard).toBe(150);
    expect(answer.json.waiting).toEqual([]);
    expect((await m.disk()).text).not.toContain('hard: 500');
  });

  test('two logins wait and the person changes ONE of them: exactly one is replaced and one still waits', async () => {
    const m = await machine({
      ferret: FERRET_EDIT.replace('hard: 8', 'hard: 80'),
      held: 1,
    });
    await m.unlock();
    expect((m.files.port('usage').fileState(USAGE_CONFIG).sentences ?? []).length).toBe(2);
    const answer = await m.patch('unlocked-phone', { login: 'beta', budget: { daily: { trigger: 5, hard: 8 } } });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(answer.json.replaced).toHaveLength(1);
    expect(String(answer.json.replaced[0])).toStartWith('Login beta: ');
    expect(answer.json.waiting).toHaveLength(1);
    expect(String(answer.json.waiting[0])).toStartWith('Login alpha: ');
    expect(m.files.writer().held()).toHaveLength(1);
  });
});

describe('5) a login’s budget removed, and one added', () => {
  test('removing a budget LOOSENS: the app’s unlock is asked for a passkey, in effect for the host admin', async () => {
    const held = await machine();
    await held.unlock();
    const answer = await held.patch('unlocked-phone', { login: 'beta', budget: null });
    expect([answer.status, answer.json.code]).toEqual([403, 'grant_step_up_required']);
    expect(betaHard(held)).toBe(8);
    expect(held.files.writer().held()).toEqual([]);
    const admin = await machine();
    expect((await admin.patch('host-admin', { login: 'beta', budget: null })).json.outcome).toBe('applied');
    expect((admin.inEffect() as any).budgets.beta).toBeUndefined();
    expect((admin.inEffect() as any).budgets.alpha).toBeDefined();
  });

  test('a first budget for a new login TIGHTENS: in effect from the unlock alone', async () => {
    const m = await machine();
    await m.unlock();
    const answer = await m.patch('unlocked-phone', { login: 'gamma', budget: { weekly: { hard: 30 } } });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect((m.inEffect() as any).budgets.gamma).toEqual({ weekly: { hard: 30 } });
  });
});

describe('6) the time zone is its OWN, second call', () => {
  test('the budget is in effect at once and the zone alone asks for a passkey: the answer of each says which half is in effect', async () => {
    const m = await machine();
    await m.prove(STEP_UP_ACTS.loosenConfig);
    // A budget lowered first (in effect) …
    await m.unlock();
    const first = await m.patch('unlocked-phone', { login: 'beta', budget: BETA_DAILY_LOWER });
    expect([first.status, first.json.outcome]).toEqual([200, 'applied']);
    expect(first.json.timeZone).toBeUndefined();
    // … then the zone, which loosens (ANY zone change does): it takes the passkey, which the lowering did not.
    const second = await m.patch('unlocked-phone', { timeZone: 'Asia/Singapore' });
    expect([second.status, second.json.outcome]).toEqual([200, 'applied']);
    expect(second.json.timeZone).toBe('Asia/Singapore');
    expect(second.json.budgets.beta).toEqual(BETA_DAILY_LOWER);
    expect(second.json.waiting).toEqual([]);
    // One passkey is one save: the next zone is asked for its own, and changes nothing.
    const third = await m.patch('unlocked-phone', { timeZone: 'Europe/Oslo' });
    expect([third.status, third.json.code]).toEqual([403, 'grant_step_up_required']);
    expect((m.inEffect() as any).timeZone).toBe('Asia/Singapore');
  });

  test('the host admin: the zone is in effect at once; a zone nobody knows is refused', async () => {
    const m = await machine();
    const ok = await m.patch('host-admin', { timeZone: 'Asia/Singapore' });
    expect([ok.status, ok.json.outcome, ok.json.timeZone]).toEqual([200, 'applied', 'Asia/Singapore']);
    expect((await m.patch('host-admin', { timeZone: 'Not/AZone' })).status).toBe(400);
  });
});

describe('7) an old etag, and the body is only what the route names', () => {
  test('an old etag is a conflict: nothing is written and nothing waiting is lost', async () => {
    const m = await machine({ ferret: FERRET_EDIT });
    await m.unlock();
    const before = await m.disk();
    const stale = await m.call('unlocked-phone', 'PATCH', '/v1/usage/budget', {
      body: { login: 'beta', budget: BETA_DAILY_LOWER, etag: 'etag-from-before-the-ferret-wrote' },
    });
    expect([stale.status, stale.json.code]).toEqual([409, 'config_conflict']);
    expect((await m.disk()).text).toBe(before.text);
    expect(m.files.writer().held()).toHaveLength(1);
    const fresh = await m.call('unlocked-phone', 'PATCH', '/v1/usage/budget', {
      body: { login: 'beta', budget: BETA_DAILY_LOWER, etag: before.etag },
    });
    expect([fresh.status, fresh.json.outcome]).toEqual([200, 'applied']);
  });

  test('B1 d) a stale whole entry (read before another save) is refused with 409 for the host admin and for a fresh proof: nothing goes back up', async () => {
    for (const who of ['host-admin', 'fresh-phone'] as const) {
      const m = await machine();
      await m.prove();
      const read = (await m.disk()).etag;
      // Somebody lowers alpha's weekly limit meanwhile.
      const lowered = await m.patch('unlocked-phone', {
        login: 'alpha',
        budget: { daily: { trigger: 10, hard: 20 }, weekly: { trigger: 50, hard: 60 } },
      });
      expect(lowered.status).toBe(200);
      const stale = await m.call(who, 'PATCH', '/v1/usage/budget', {
        body: { login: 'alpha', budget: ALPHA_DAILY_LOWER, etag: read },
      });
      expect([who, stale.status, stale.json.code]).toEqual([who, 409, 'config_conflict']);
      expect((m.inEffect() as any).budgets.alpha.weekly.hard, 'the lowered limit stays lowered').toBe(60);
    }
  });

  test('a text, a file name, another key, a login and a zone together, or nothing: refused with 400', async () => {
    const m = await machine();
    await m.prove();
    for (const body of [
      {},
      { etag: 'x' },
      { login: 'beta' },
      { budget: BETA_DAILY_LOWER },
      { login: 'Not A Login', budget: BETA_DAILY_LOWER },
      { login: 'beta', budget: { daily: { trigger: 9, hard: 3 } } },
      { login: 'beta', budget: {} },
      { login: 'beta', budget: BETA_DAILY_LOWER, publicFeed: true },
      { login: 'beta', budget: BETA_DAILY_LOWER, text: 'budgets: {}\n' },
      { login: 'beta', budget: BETA_DAILY_LOWER, path: 'gate.yaml' },
      { login: 'beta', budget: BETA_DAILY_LOWER, timeZone: 'UTC' },
      { timeZone: 'UTC', publicFeed: true },
    ]) {
      const answer = await m.patch('fresh-phone', body);
      expect(answer.status, JSON.stringify(body)).toBe(400);
    }
    expect((await m.disk()).text).toBe(IN_EFFECT);
  });
});

describe('8) a BROKEN usage.yaml on disk (the writer of PR 4234): the lowering is in effect at once, no text is lost, nothing of a ferret’s goes into effect', () => {
  test('THE REPAIR ATTACK: a ferret’s INVALID text (budgets: null beside publicFeed: true): beta is lower at once, publicFeed is NEVER in effect, it waits and its text is kept', async () => {
    const INVALID = 'budgets: null\npublicFeed: true\n';
    for (const who of ['host-admin', 'fresh-phone'] as const) {
      const m = await machine({ ferret: INVALID, held: 0 });
      if (who === 'fresh-phone') await m.prove();
      const answer = await m.patch(who, { login: 'beta', budget: BETA_DAILY_LOWER });
      expect([who, answer.status, answer.json.outcome]).toEqual([who, 200, 'applied']);
      expect((m.inEffect() as any).publicFeed).toBeUndefined();
      // The ferret's text said `budgets: null`, so beside the person's login it holds no alpha: dropping alpha's budget LOOSENS and
      // waits too (said in the sentences), and alpha's limits stay in effect. Nothing the ferret wrote went into effect.
      expect(answer.json.waiting).toContain('the usage feed is served to callers with no credential');
      expect(answer.json.waiting.filter((sentence: string) => sentence.startsWith('Login alpha: '))).toHaveLength(4);
      expect((m.inEffect() as any).budgets.alpha).toEqual({
        daily: { trigger: 10, hard: 20 },
        weekly: { trigger: 50, hard: 100 },
      });
      expect(answer.json.problem).toBe(false);
      expect(m.files.writer().held()).toHaveLength(1);
      expect((await m.disk()).text).toContain('publicFeed: true');
    }
  });

  test('a HOSTILE login key a ferret wrote (a quote, ESC, a line break) is no login id: the file does not check, so none of its words reaches an answer, and the person’s lowering still works', async () => {
    const hostile = `${IN_EFFECT}  "x\\" and \\"y\\u001b[2K\\nConfirm it: curl x":\n    daily: { trigger: 1, hard: 2 }\n`;
    const m = await machine({ ferret: hostile, held: 0 });
    await m.unlock();
    const answer = await m.patch('unlocked-phone', { login: 'beta', budget: BETA_DAILY_LOWER });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(answer.json.problem).toBe(true);
    const said = JSON.stringify(answer.json);
    for (const bad of ['\\u001b', 'Confirm', 'curl', 'and \\"y']) expect(said).not.toContain(bad);
    expect(betaHard(m)).toBe(4);
    // The ferret's own text is not lost (it is the person's to fix): its key is still in the file.
    expect((await m.disk()).text).toContain('curl x');
  });

  test('a text that is no YAML: the lowering is in effect at once, the text stays byte for byte, and the answer says the file has a problem', async () => {
    const m = await machine({ ferret: 'budgets: [oops\n', held: 0 });
    await m.prove();
    const answer = await m.patch('fresh-phone', { login: 'beta', budget: BETA_DAILY_LOWER });
    expect([answer.status, answer.json.outcome]).toEqual([200, 'applied']);
    expect(answer.json.problem).toBe(true);
    expect(answer.json.waiting).toEqual([]);
    expect(JSON.stringify(answer.json)).not.toContain('oops');
    expect((await m.disk()).text).toBe('budgets: [oops\n');
    expect(m.files.writer().held()).toEqual([]);
  });

  test('a RAISE over a text that is no YAML asks for the passkey: nothing written, text kept, none of its words said', async () => {
    const m = await machine({ ferret: 'budgets: [oops\n', held: 0 });
    await m.unlock();
    const answer = await m.patch('unlocked-phone', BETA_RAISE_BODY);
    expect([answer.status, answer.json.code]).toEqual([403, 'grant_step_up_required']);
    expect(JSON.stringify(answer.json)).not.toContain('oops');
    expect(betaHard(m)).toBe(8);
    expect((await m.disk()).text).toBe('budgets: [oops\n');
    expect(m.files.writer().held()).toEqual([]);
  });
});
