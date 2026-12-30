/**
 * ONE PASSKEY COVERS THE SETTINGS AND THE LOGIN MARKS OF ONE SAVE, over the real stack (nothing in between faked that decides):
 * the real `PATCH /v1/warden/config` route, Gate's PRODUCTION admission over Access's REAL step-up service (real WebAuthn
 * ceremonies from a software authenticator), the kernel's real config writer over an in-memory disk holding `warden.yaml` and two
 * login files, and Gate's own loosening judge asked of the call in progress.
 *
 * The one stand-in is the settings service (the route's `subsystem`, which here saves through Warden's REAL
 * `ConfigWardenConfigStore`). Logins' change service and port are Logins' REAL ones over the kernel's real config port.
 * Everything that judges a write is the production code.
 *
 * Red rows first: a save that gives a mark and has no fresh proof writes NOTHING (neither file); a name no login has refuses
 * before the proof is touched; a save that only takes marks away needs no proof.
 */
import { describe, expect, test } from 'bun:test';
import { ApiError, headersFrom, queryFrom, type ApiRequest } from '@ferretry/kernel/contract';
import { config, currentActor, currentStanding, runInCall, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { toBase64Url } from '../../../access/daemon/lib/proof/binary.ts';
import { stepUpProvider } from '../../../access/daemon/step-up-provider.ts';
import { fixture, phone } from '../../../access/tests/support/daemon/step-up-fixture.ts';
import {
  assertion,
  CREDENTIAL_ID,
  es256Authenticator,
  ORIGIN,
  registration,
} from '../../../access/tests/support/daemon/passkey-authenticator.ts';
import {
  DEFAULT_GATE_CONFIG,
  FULL_DEVICE_GRANTS,
  type MachineSkippableStepUpAct,
  STEP_UP_ACTS,
} from '../../../../core/gate/contract/index.ts';
import { FakeDeviceProvider, FakeFerretBearers, holder } from '../../../../core/gate/contract/testing/index.ts';
import { GateAdmission } from '../../../../core/gate/daemon/lib/api/admission.ts';
import { FailClosedStepUps } from '../../../../core/gate/daemon/lib/step-up/witness.ts';
import { ADMIN, carried, declaredRoute, request, WARDEN } from '../../../../core/gate/tests/unit/daemon/support.ts';
import { LOGINS_CONFIG } from '../../../logins/contract/index.ts';
import { loginChangesPort } from '../../../logins/daemon/lib/changes/port.ts';
import { LoginChangeService } from '../../../logins/daemon/lib/changes/service.ts';
import { WARDEN_CONFIG, effectiveWardenConfig, type WardenFile } from '../../contract/index.ts';
import { ConfigWardenConfigStore } from '../../daemon/adapters/index.ts';
import { applyWardenConfigPatch, parseWardenConfigPatch } from '../../daemon/lib/config.ts';
import { wardenRoutes } from '../../daemon/routes.ts';

const NOW_MS = Date.parse('2026-12-25T12:00:00.000Z');
const HOME = '/home/fy';
const ROUTE = 'PATCH /v1/warden/config';
const WARDEN_DISK = `${HOME}/config/warden.yaml`;

/** Two logins that exist, both taken out of the automatic moves by the owner: letting one in again is what a save needs a proof for. */
const SEED: Readonly<Record<string, string>> = {
  'warden.yaml': 'enabled: true\n',
  'logins/alpha.yaml': 'harness: claude-code\nallowAutoMove: false\n',
  'logins/beta.yaml': 'harness: claude-code\nallowAutoMove: false\n',
};

async function machine(
  options: { readonly grants?: typeof FULL_DEVICE_GRANTS; readonly memory?: Map<string, unknown> } = {},
) {
  const access = fixture({ window: { minutes: 0 }, nowMs: NOW_MS, settings: {} });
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
  /** The normal UNLOCK on opening the app: holds the window, never a fresh proof. */
  const unlock = async () => {
    expect((await access.service.unlockOptions(caller, ORIGIN)).ok).toBe(true);
    expect((await access.service.unlock(caller, await signed())).ok).toBe(true);
  };
  /** A passkey proved just now, for `act`. */
  const prove = async (act?: MachineSkippableStepUpAct) => {
    await unlock();
    expect((await access.service.stepUpOptions(caller, ORIGIN, act)).ok).toBe(true);
    expect((await access.service.stepUp(caller, await signed())).ok).toBe(true);
  };

  const devices = new FakeDeviceProvider();
  devices.enrol(holder(phone.deviceId), options.grants ?? FULL_DEVICE_GRANTS, instantFromEpochMs(NOW_MS + 3_600_000));
  const witness = stepUpProvider(() => access.service);
  const gate = new GateAdmission({
    tokens: () => ({ admin: ADMIN, warden: WARDEN }),
    ferrets: () => new FakeFerretBearers(),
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
    home: HOME,
    defs: [
      { plugin: 'warden', def: WARDEN_CONFIG },
      { plugin: 'logins', def: LOGINS_CONFIG },
    ],
    fs,
    clock: fixedClock('2026-12-25T12:00:00Z'),
    log: scopedLog(() => {}, 'test'),
    binary: 'fy',
    // The judge the daemon hands the writer: Gate's own, asked of the call in progress.
    judge: input =>
      gate.judgeConfigWrite({ ...input, actor: currentActor(), standing: currentStanding() } as never) === 'apply',
  });
  for (const [path, text] of Object.entries(SEED)) await fs.writeAtomic(`${HOME}/config/${path}`, text, 0o600);
  await files.reload();

  const warden = files.port('warden');
  const logins = files.port('logins');
  const store = new ConfigWardenConfigStore(warden);
  const view = (held?: readonly string[]) => ({
    config: effectiveWardenConfig((warden.file(WARDEN_CONFIG) ?? {}) as WardenFile),
    accounts: [],
    warnings: [],
    ...(held === undefined || held.length === 0 ? {} : { held: [...held] }),
  });
  // The route's settings service: the REAL store behind it, the patch merged as the sweep service merges it.
  const subsystem = {
    config: async () => view(),
    updateConfig: async (patch: unknown, options?: { nameJevKey?: boolean }) => {
      const parsed = parseWardenConfigPatch(patch);
      const next = applyWardenConfigPatch(
        effectiveWardenConfig((warden.file(WARDEN_CONFIG) ?? {}) as WardenFile),
        parsed,
      );
      return view(await store.write(next, parsed, options));
    },
  };
  const ids = ['alpha', 'beta'];
  const marked = (id: string): boolean =>
    (logins.collection(LOGINS_CONFIG as never).get(id) as { allowAutoMove?: boolean } | undefined)?.allowAutoMove ===
    true;
  // Logins' REAL change service and port (the one its feature builds), over the kernel's real config port: stage + apply
  // write the mark with `writeAsCaller`, so the caller's own standing judges it. Only what is not about marks is bare.
  let minted = 0;
  const changeService = new LoginChangeService({
    files: () => logins.collection(LOGINS_CONFIG as never) as never,
    etag: id => logins.etag(LOGINS_CONFIG, id),
    presets: async () => [],
    newKeys: { add: async () => 'exists', takeBack: async () => false },
    savedKey: async () => true,
    machineName: () => 'this machine',
    usedBy: async () => [],
    view: async () => undefined,
    signOut: async () => {
      throw new Error('no sign-out here');
    },
    write: (id, patch, ifMatch) => logins.writeAsCaller(LOGINS_CONFIG, id, { patch } as never, { ifMatch } as never),
    remove: (id, ifMatch) => logins.remove(LOGINS_CONFIG, id, { ifMatch, refuseIfHeld: true } as never),
    absent: id => !(logins.collection(LOGINS_CONFIG as never) as Map<string, unknown>).has(id),
    countedOn: async () => false,
    changed: () => undefined,
    now: () => NOW_MS,
    mintId: () => {
      minted += 1;
      return `change${minted}`;
    },
  });
  const changes = loginChangesPort({
    stage: (change, options) => changeService.stage(change, options),
    apply: (id, door) => changeService.apply(id, door),
    discard: id => changeService.discard(id),
  });
  // The plan file lives in memory the test can hand to a second machine: "the daemon ended" is a new daemon over the same files.
  const memory = options.memory ?? new Map<string, unknown>();
  const kernel = {
    config: { file: (def: never) => warden.file(def) },
    state: {
      read: async (def: { path: string }) => ({ ok: true as const, value: memory.get(def.path) }),
      update: async (def: { path: string }, next: (current: unknown) => unknown) => {
        const value = next(memory.get(def.path));
        memory.set(def.path, value);
        return { ok: true as const, value };
      },
    },
    clock: { nowMs: () => NOW_MS },
  };
  const uses = {
    logins: { current: () => ({ list: async () => ({ logins: ids.map(id => ({ id, allowAutoMove: marked(id) })) }) }) },
    loginChanges: { current: () => changes },
  };
  const press = { kernel, uses };
  const handlers = wardenRoutes(subsystem as never, { mayTouch: () => false } as never, undefined, press as never);
  const route = await declaredRoute(ROUTE);

  /** One call of the real route, admitted by the real Gate, run inside its own call scope. */
  const save = async (body: unknown) => {
    const admitted = request({
      method: 'PATCH',
      path: '/v1/warden/config',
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
      text: async () => JSON.stringify(body),
    };
    try {
      const response = await runInCall({ actor: decision.actor, standing: decision.standing }, () =>
        handlers[ROUTE]({ ...decision.standing, request: served, params: new Map() } as never),
      );
      return { status: response.status, json: JSON.parse(response.body) as Record<string, any> };
    } catch (error) {
      if (error instanceof ApiError) return { status: error.status, json: { code: error.code, error: error.message } };
      throw error;
    }
  };
  const disk = async (path: string): Promise<string> => String((await fs.readText?.(path)) ?? '');
  /** The route that reads the settings: the page's own read, which carries a save that did not finish. */
  const read = async () => {
    const answer = await handlers['GET /v1/warden/config']({ request: {} as never, params: new Map() } as never);
    return JSON.parse(answer.body) as Record<string, any>;
  };
  return { unlock, prove, save, read, marked, warden, disk, fs, memory };
}

const GIVE_ALPHA = { layers: { llm: true }, autoMoveLogins: { allow: ['alpha'], stop: [] } };

describe('one save of the settings and the login marks, over the real stack', () => {
  test('one fresh passkey proof puts BOTH the settings and the mark into effect, and is then spent', async () => {
    const m = await machine();
    await m.prove(STEP_UP_ACTS.loosenConfig);

    const answer = await m.save(GIVE_ALPHA);

    expect(answer.status).toBe(200);
    expect(answer.json.held).toBeUndefined();
    expect((m.warden.file(WARDEN_CONFIG) as WardenFile).layers?.llm).toBe(true);
    expect(m.marked('alpha')).toBe(true);
    expect(
      answer.json.onePress.files.map((file: { file: string; status: string }) => [file.file, file.status]),
    ).toEqual([
      ['warden.yaml', 'done'],
      ['logins/alpha.yaml', 'done'],
    ]);
    expect(answer.json.onePress.unfinished).toBe(false);

    // The proof was ONE act's: it is spent. A mark taken away needs none, a mark given again asks again and writes nothing meanwhile.
    expect((await m.save({ autoMoveLogins: { allow: [], stop: ['alpha'] } })).status).toBe(200);
    expect(m.marked('alpha')).toBe(false);
    const asked = await m.save({ autoMoveLogins: { allow: ['beta'], stop: [] } });
    expect(asked.status).toBe(403);
    expect(asked.json.code).toBe('grant_step_up_required');
    expect(m.marked('beta')).toBe(false);
  });

  test('a save that gives a mark with NO fresh proof writes neither file, and says which proof it needs', async () => {
    const m = await machine();
    await m.unlock();
    const before = await m.disk(WARDEN_DISK);

    const answer = await m.save(GIVE_ALPHA);

    expect(answer.status).toBe(403);
    expect(answer.json.code).toBe('grant_step_up_required');
    expect(answer.json.demand.act).toBe(STEP_UP_ACTS.loosenConfig);
    expect(m.marked('alpha')).toBe(false);
    expect((m.warden.file(WARDEN_CONFIG) as WardenFile).layers?.llm).toBeUndefined();
    expect(await m.disk(WARDEN_DISK)).toBe(before);
  });

  test('a login this machine does not have refuses the save before the proof is touched: the same proof still saves the real one', async () => {
    const m = await machine();
    await m.prove(STEP_UP_ACTS.loosenConfig);

    const refused = await m.save({ layers: { llm: true }, autoMoveLogins: { allow: ['alpha', 'ghost'], stop: [] } });
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('login_unknown');
    expect(refused.json.error).toContain('"ghost"');
    expect((m.warden.file(WARDEN_CONFIG) as WardenFile).layers?.llm).toBeUndefined();
    expect(m.marked('alpha')).toBe(false);

    const saved = await m.save(GIVE_ALPHA);
    expect(saved.status).toBe(200);
    expect(m.marked('alpha')).toBe(true);
  });

  test('a save that only takes a mark away needs no proof at all: unlocked is enough', async () => {
    const m = await machine();
    await m.prove(STEP_UP_ACTS.loosenConfig);
    expect((await m.save({ autoMoveLogins: { allow: ['beta'], stop: [] } })).status).toBe(200);
    expect(m.marked('beta')).toBe(true);
    // The proof is spent; the device is only unlocked now.

    const answer = await m.save({ autoMoveLogins: { allow: [], stop: ['beta'] } });

    expect(answer.status).toBe(200);
    expect(m.marked('beta')).toBe(false);
    expect(answer.json.onePress.files.map((file: { file: string; status: string }) => file.file)).toEqual([
      'logins/beta.yaml',
    ]);
  });

  test('the passkey window names the logins and what the save loosens', async () => {
    const m = await machine();
    await m.unlock();

    const answer = await m.save({
      layers: { llm: true },
      autoMoveLogins: { allow: ['alpha'], stop: [] },
    });

    expect(answer.status).toBe(403);
    expect(answer.json.error).toContain('“alpha”');
    expect(answer.json.error).toContain('An AI on your own login may investigate ferrets that look stuck');
  });

  test('the passkey window says so when the same save also names the Jev key, which can spend', async () => {
    const m = await machine();
    await m.unlock();

    const answer = await m.save({ ...GIVE_ALPHA, nameJevKey: true });

    expect(answer.status).toBe(403);
    expect(answer.json.error).toContain('name the Jev key, which can spend money');
  });

  test('a device WITHOUT the logins’ right: the mark is held, never in effect, and the settings of the same save still are', async () => {
    const m = await machine({ grants: { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } } });
    await m.prove(STEP_UP_ACTS.loosenConfig);

    const answer = await m.save(GIVE_ALPHA);

    expect(answer.status).toBe(200);
    // The mark is NOT in effect for a device that may not configure logins: held, with the sentence, and the settings of the same save are.
    expect(m.marked('alpha')).toBe(false);
    expect(answer.json.held.length).toBeGreaterThan(0);
    expect(
      answer.json.onePress.files.map((file: { file: string; status: string }) => [file.file, file.status]),
    ).toEqual([
      ['warden.yaml', 'done'],
      ['logins/alpha.yaml', 'held'],
    ]);
    expect((m.warden.file(WARDEN_CONFIG) as WardenFile).layers?.llm).toBe(true);
  });

  test('the daemon ended between the files: a NEW daemon over the same files says warden.yaml landed and the mark did not', async () => {
    const first = await machine();
    await first.prove(STEP_UP_ACTS.loosenConfig);
    // warden.yaml was written; the daemon ended before the login file (what the plan file would say after the first step).
    first.memory.set('one-press.json', {
      format: 1,
      startedAt: '2026-12-25T12:00:00.000Z',
      steps: [
        { file: 'warden.yaml', kind: 'settings', status: 'done' },
        { file: 'logins/alpha.yaml', kind: 'mark', id: 'alpha', allowed: true, status: 'running' },
      ],
    });

    const page = await first.read();

    expect(page.onePress.unfinished).toBe(true);
    expect(page.onePress.files.map((file: { file: string; status: string }) => [file.file, file.status])).toEqual([
      ['warden.yaml', 'done'],
      ['logins/alpha.yaml', 'failed'],
    ]);

    // The next save that lands both files replaces the plan: the page then says nothing is unfinished.
    await first.save(GIVE_ALPHA);
    expect(first.marked('alpha')).toBe(true);
    expect((await first.read()).onePress).toBeUndefined();
  });
});
