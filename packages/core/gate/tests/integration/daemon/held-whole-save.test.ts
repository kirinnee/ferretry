/**
 * A waiting config change is never put into effect by somebody else's WHOLE-text save (held-save-fix.md, part A).
 *
 * A ferret's edit that loosens is written to disk and HELD. A settings form then reads the text on DISK, changes one
 * line and saves the WHOLE text. Before the fix, a saver who may loosen had everything in that text accepted, the
 * ferret's edit too, and nobody saw its sentence.
 *
 * The real thing end to end, nothing in between faked: the real `PUT /v1/config/file` handler, Gate's PRODUCTION
 * admission (`GateAdmission`) over Access's REAL step-up service and registry (real WebAuthn ceremonies from a software
 * authenticator), and the kernel's real config writer over an in-memory disk. The file is `limits.yaml` (Ferrets' real
 * definition); the ferret's edit turns Ferretry settings on for agents, a loosening.
 */
import { describe, expect, test } from 'bun:test';
import { ApiError, type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { config, currentActor, currentStanding, runInCall, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { configItemVerbs, MCP_ITEM_KEYS } from '@ferretry/kernel/manifest';
import { PROJECT_SETTINGS_CONFIG } from '../../../../../plugins/projects/contract/index.ts';
import { MCP_CONFIG } from '../../../../../plugins/mcp/contract/index.ts';
import { ClientMachineGateway } from '../../../../../cli/src/lib/machine/gateway.ts';
import { savePermissionMode } from '../../../../../plugins/runtimes/app/lib/harness-permission-files.ts';
import { CLAUDE_CODE_CONFIG, CLAUDE_CODE_SETTINGS } from '../../../../../plugins/claude-code/contract/index.ts';
import { CODEX_CONFIG } from '../../../../../plugins/codex/contract/index.ts';
import { effectiveAgentControl, LimitsConfigFile } from '../../../../ferrets/contract/state/limits.state.ts';
import { setAgentControl } from '../../../../../cli/src/lib/commands/machine.ts';
import { agentControlSave } from '../../../../ferrets/daemon/lib/agent-control/save.ts';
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
import { ADMIN, carried, declaredRoute, local, request, WARDEN } from '../../unit/daemon/support.ts';
import { bodyOf, boot, dispatch, GATE_YAML, HOME, seeded } from '../../support/build-world.ts';
import { CLIENT_HEADER } from '../../../daemon/lib/api/admission.ts';

const NOW_MS = Date.parse('2026-12-22T12:00:00.000Z');
const FILE = 'limits.yaml';
const DISK = `/home/fy/config/${FILE}`;

/** What the owner has in effect (the two switches that start on, turned off), then what a ferret wrote beside it (a loosening), then the person's own save. */
const IN_EFFECT = 'enabled: true\nagentControl:\n  ferretrySettings: false\n  pageScripts: false\n';
const FERRET_EDIT = 'enabled: true\nagentControl:\n  ferretrySettings: true\n  pageScripts: false\n';

type Who = 'unlocked-phone' | 'fresh-phone' | 'host-admin';

/** The files a machine holds: what is in effect, and what a ferret wrote beside it afterwards (held). */
interface Setup {
  readonly defs: readonly { readonly plugin: string; readonly def: any }[];
  readonly seed: Readonly<Record<string, string>>;
  readonly ferret: Readonly<Record<string, string>>;
  /** How many edits are HELD after the ferret's write: absent, one per file it wrote (an invalid edit is not held). */
  readonly held?: number;
  /** Files the ferret REMOVED (a held removal when removing loosens). */
  readonly removed?: readonly string[];
}
const LIMITS: Setup = {
  defs: [{ plugin: 'ferrets', def: LimitsConfigFile }],
  seed: { [FILE]: IN_EFFECT },
  ferret: { [FILE]: FERRET_EDIT },
};

/**
 * One machine: the real writer holding `limits.yaml` with a ferret's loosening HELD, and the owner's phone paired with
 * its passkey enrolled over Access's real step-up service.
 */
async function machine(setup: Setup = LIMITS) {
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
  /** The normal UNLOCK on opening the app: a passkey assertion that holds the window and never a fresh proof. */
  const unlock = async () => {
    expect((await access.service.unlockOptions(caller, ORIGIN)).ok).toBe(true);
    expect((await access.service.unlock(caller, await signed())).ok).toBe(true);
  };
  /** A passkey proved just now, for `act` (or for no act at all). */
  const prove = async (act?: MachineSkippableStepUpAct) => {
    await unlock();
    expect((await access.service.stepUpOptions(caller, ORIGIN, act)).ok).toBe(true);
    expect((await access.service.stepUp(caller, await signed())).ok).toBe(true);
  };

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
    now: () => instantFromEpochMs(NOW_MS),
    refused: () => undefined,
    recorded: () => undefined,
    clientName: 'fy',
  });

  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: '/home/fy',
    defs: [...setup.defs],
    fs,
    clock: fixedClock('2026-12-22T12:00:00Z'),
    log: scopedLog(() => {}, 'test'),
    binary: 'fy',
    // The judge the daemon hands the writer: Gate's own, asked of the call in progress (the field-save route asks it).
    judge: input =>
      gate.judgeConfigWrite({ ...input, actor: currentActor(), standing: currentStanding() } as never) === 'apply',
  });
  for (const [path, text] of Object.entries(setup.seed)) await fs.writeAtomic(`/home/fy/config/${path}`, text, 0o600);
  await files.reload();
  // A program the machine did not accept yet waits (no accepted record), whoever put it there: the owner's own yes is part of
  // this machine's set-up, so that what is seeded here is IN EFFECT, as a file the owner chose.
  for (const waiting of files.writer().held())
    expect(await files.writer().confirm((waiting as { id: string }).id)).toBe(true);
  expect(files.writer().held()).toHaveLength(0);
  // The ferret's write: straight onto the disk, as its own `config.write` leaves it, picked up by the next load.
  for (const [path, text] of Object.entries(setup.ferret)) await fs.writeAtomic(`/home/fy/config/${path}`, text, 0o600);
  for (const path of setup.removed ?? []) await fs.remove(`/home/fy/config/${path}`);
  await files.reload();
  expect(files.writer().held()).toHaveLength(
    setup.held ?? Object.keys(setup.ferret).length + (setup.removed ?? []).length,
  );

  const handlers = config.configRoutes({
    writer: () => files.writer(),
    admission: () => gate,
    home: '/home/fy',
    binary: 'fy',
  });

  // Ferrets' own route that saves ONE agent-control switch, where the machine holds `limits.yaml`.
  const fieldRoutes: Record<string, (call: { request: ApiRequest }) => Promise<any>> = setup.defs.some(
    d => d.plugin === 'ferrets',
  )
    ? { 'PATCH /v1/ferrets/agent-control': async call => await agentControlSave(files.port('ferrets'))(call.request) }
    : {};

  /** One call of the real route, admitted by the real Gate, run inside its own call scope. */
  const call = async (
    who: Who,
    method: 'GET' | 'PUT' | 'PATCH' | 'POST',
    path: string,
    init: { body?: unknown; query?: [string, string][] } = {},
  ) => {
    const route = await declaredRoute(`${method} ${path}`);
    const admitted = request(
      who === 'host-admin'
        ? { method, path, bearer: ADMIN, arrival: local(), headers: { [CLIENT_HEADER]: 'cli' } }
        : { method, path, device: phone.deviceId, appSession: phone.appSession, arrival: carried() },
    );
    const decision = gate.admit({ table: 'route', descriptor: route, request: admitted, params: new Map() });
    if (decision.outcome !== 'admitted')
      return { status: decision.response.status, json: JSON.parse(String(decision.response.body)) };
    const served: ApiRequest = {
      ...admitted,
      query: queryFrom(init.query ?? []),
      headers: headersFrom({}),
      arrival: who === 'host-admin' ? local(true) : admitted.arrival,
      text: async () => JSON.stringify(init.body ?? {}),
    };
    try {
      const response = await runInCall({ actor: decision.actor, standing: decision.standing }, () =>
        (fieldRoutes[`${method} ${path}`] ?? handlers[`${method} ${path}` as keyof typeof handlers])({
          request: served,
          params: new Map(),
        } as never),
      );
      return { status: response.status, json: JSON.parse(response.body) as Record<string, any> };
    } catch (error) {
      // The route answers a refusal by throwing its `ApiError`; the server turns it into this status and code.
      if (error instanceof ApiError) return { status: error.status, json: { code: error.code, error: error.message } };
      throw error;
    }
  };

  /** What a settings form does: read the text on DISK, then save a WHOLE text over it. */
  const readDisk = async (who: Who, file = FILE) => {
    const read = await call(who, 'GET', '/v1/config/file', { query: [['path', file]] });
    expect(read.status).toBe(200);
    return read.json as { text: string; etag: string };
  };
  const save = async (who: Who, text: string, etag?: string, file = FILE) => {
    const base = etag ?? (await readDisk(who, file)).etag;
    return await call(who, 'PUT', '/v1/config/file', { body: { path: file, text, etag: base } });
  };
  /** The route's own client as a form or a setter holds it: `call(route, { query, body })`, throwing on a refusal. */
  const client = (who: Who) => ({
    call: async (route: string, options: { query?: Record<string, string>; body?: unknown } = {}) => {
      const [method, path] = route.split(' ') as ['GET' | 'PUT' | 'PATCH' | 'POST', string];
      const answered = await call(who, method, path, {
        body: options.body,
        query: Object.entries(options.query ?? {}),
      });
      if (answered.status >= 300) throw new Error(`${route} answered ${answered.status}`);
      return answered.json;
    },
  });

  return { access, files, fs, unlock, prove, call, client, readDisk, save, handlers };
}

/** The person's own change to the form: one NEUTRAL line (it neither loosens nor tightens), beside whatever is on disk. */
const withNeutral = (text: string): string => `${text}ionice: true\n`;

describe('a whole-text save over a waiting edit never puts that edit into effect', () => {
  test('b) the normal UNLOCK alone (default settings): the app loosens nothing, the edit stays waiting', async () => {
    const m = await machine();
    await m.unlock();
    const disk = await m.readDisk('unlocked-phone');
    expect(disk.text).toBe(FERRET_EDIT);
    const answer = await m.save('unlocked-phone', withNeutral(disk.text));
    expect(answer.status).toBe(200);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('e) the host admin, through `fy`’s own setter path (ONE switch sent to the field route): in effect, the waiting edit stays waiting', async () => {
    const m = await machine();
    // The setter's own code (`ClientMachineGateway.setAgentControl`), its client talking to the real route.
    const gateway = new ClientMachineGateway(
      { call: async () => ({}) } as never,
      m.client('host-admin') as never,
      m.client('host-admin') as never,
    );
    const result = await gateway.setAgentControl('browsers', false);
    expect(result.outcome).toBe('applied');
    expect(result.agentControl).toMatchObject({ browsers: false, ferretrySettings: false });
    expect(result.waiting).toHaveLength(1);
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('a) a fresh passkey proof with no act: the whole save is held, the edit stays waiting', async () => {
    const m = await machine();
    await m.prove();
    const disk = await m.readDisk('fresh-phone');
    const answer = await m.save('fresh-phone', withNeutral(disk.text));
    expect(answer.status).toBe(200);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('a loosen-config proof is not spent on a save that is held anyway', async () => {
    const m = await machine();
    await m.prove(STEP_UP_ACTS.loosenConfig);
    const disk = await m.readDisk('fresh-phone');
    const answer = await m.save('fresh-phone', withNeutral(disk.text));
    expect(answer.json.outcome).toBe('pending');
    expect(m.access.registry.freshlyHeld(phone, NOW_MS)).toBe(true);
  });

  test('d) a save whose etag predates the ferret’s edit is a conflict, and nothing is lost', async () => {
    const m = await machine();
    await m.prove();
    const answer = await m.save('fresh-phone', withNeutral(IN_EFFECT), 'etag-from-before-the-ferret-wrote');
    expect(answer.status).toBe(409);
    expect(m.files.writer().held()).toHaveLength(1);
    expect((await m.readDisk('fresh-phone')).text).toBe(FERRET_EDIT);
  });

  test('g) a whole text that no longer loosens takes effect: that is how a person drops the waiting change', async () => {
    const m = await machine();
    await m.prove();
    const answer = await m.save('fresh-phone', withNeutral(IN_EFFECT));
    expect(answer.status).toBe(200);
    expect(answer.json.outcome).toBe('applied');
    expect(m.files.writer().held()).toEqual([]);
  });
});

const confirm = async (m: Awaited<ReturnType<typeof machine>>, etag: string, file = FILE) => {
  await m.prove(STEP_UP_ACTS.loosenConfig);
  return await m.call('fresh-phone', 'POST', '/v1/config/confirm', { body: { path: file, etag } });
};

describe('a held edit has exactly one way into effect: its own confirmation, by the etag that was reviewed', () => {
  test('f) confirm releases exactly the waiting etag, the saver’s own line with it', async () => {
    const m = await machine();
    await m.prove();
    const saved = await m.save('fresh-phone', withNeutral(FERRET_EDIT));
    expect(saved.json.outcome).toBe('pending');
    const waiting = saved.json.etag as string;
    expect(
      m.files
        .writer()
        .held()
        .map(item => item.etag),
    ).toEqual([waiting]);
    const confirmed = await confirm(m, waiting);
    expect(confirmed.json.confirmed).toBe(true);
    expect(m.files.writer().held()).toEqual([]);
    expect((await m.readDisk('fresh-phone')).text).toBe(withNeutral(FERRET_EDIT));
  });

  test('i) a confirm for the etag seen BEFORE somebody saved releases nothing', async () => {
    const m = await machine();
    await m.unlock();
    const reviewed = (await m.readDisk('unlocked-phone')).etag;
    await m.prove();
    const saved = await m.save('fresh-phone', withNeutral(FERRET_EDIT));
    expect(saved.json.outcome).toBe('pending');
    expect(saved.json.etag).not.toBe(reviewed);
    const old = await confirm(m, reviewed);
    expect(old.json.confirmed).toBe(false);
    expect(m.files.writer().held()).toHaveLength(1);
    expect((await m.readDisk('fresh-phone')).text).toBe(withNeutral(FERRET_EDIT));
  });

  test('f) a file that changed after the review is not confirmed by the old etag', async () => {
    const m = await machine();
    await m.prove();
    const first = (await m.save('fresh-phone', withNeutral(FERRET_EDIT))).json.etag as string;
    await m.prove();
    const second = await m.save('fresh-phone', `${withNeutral(FERRET_EDIT)}# the person added a note\n`);
    expect(second.json.outcome).toBe('pending');
    expect((await confirm(m, first)).json.confirmed).toBe(false);
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('confirm(id) and discard(id) both work on an edit that became held through a whole-text save', async () => {
    const confirming = await machine();
    await confirming.prove();
    await confirming.save('fresh-phone', withNeutral(FERRET_EDIT));
    const [one] = confirming.files.writer().held();
    expect(await confirming.files.writer().confirm((one as { id: string }).id)).toBe(true);
    expect(confirming.files.writer().held()).toEqual([]);

    const discarding = await machine();
    await discarding.prove();
    await discarding.save('fresh-phone', withNeutral(FERRET_EDIT));
    const [other] = discarding.files.writer().held();
    expect(await discarding.files.writer().discard((other as { id: string }).id)).toBe(true);
    expect(discarding.files.writer().held()).toEqual([]);
    expect((await discarding.readDisk('fresh-phone')).text).toBe(IN_EFFECT);
  });

  test('k) ANY loosening against the version in effect holds the whole text: held 5000, saved 4999 is still held', async () => {
    const m = await machine({
      defs: LIMITS.defs,
      seed: { [FILE]: 'enabled: true\nfleet:\n  tasksMax: 1000\n' },
      ferret: { [FILE]: 'enabled: true\nfleet:\n  tasksMax: 5000\n' },
    });
    await m.prove();
    const answer = await m.save('fresh-phone', 'enabled: true\nfleet:\n  tasksMax: 4999\n');
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
    expect((await m.readDisk('fresh-phone')).text).toContain('4999');
  });

  test('a save of the in-effect text drops the waiting change, and a tighter text does too', async () => {
    const dropping = await machine();
    await dropping.prove();
    expect((await dropping.save('fresh-phone', IN_EFFECT)).json.outcome).toBe('applied');
    expect(dropping.files.writer().held()).toEqual([]);

    const tightening = await machine({
      defs: LIMITS.defs,
      seed: { [FILE]: 'enabled: true\nfleet:\n  tasksMax: 1000\n' },
      ferret: { [FILE]: 'enabled: true\nfleet:\n  tasksMax: 5000\n' },
    });
    await tightening.prove();
    expect((await tightening.save('fresh-phone', 'enabled: true\nfleet:\n  tasksMax: 900\n')).json.outcome).toBe(
      'applied',
    );
    expect(tightening.files.writer().held()).toEqual([]);
  });

  test('c) a FIELD save (a patch) keeps today’s behaviour: the own field takes effect, the waiting edit stays held', async () => {
    const m = await machine();
    await m.unlock();
    const written = await m.files.writeAsOwner('ferrets', LimitsConfigFile, undefined, { patch: { ionice: true } });
    expect(written.kind).toBe('applied');
    expect(m.files.writer().held()).toHaveLength(1);
    const text = (await m.readDisk('fresh-phone', FILE)).text;
    expect(text).toContain('ferretrySettings: true');
    expect(text).toContain('ionice: true');
  });
});

describe('the settings forms and the fy setters, end to end', () => {
  test('h) Agent permissions, the worst case: a waiting `binary` is not put into effect by switching to a tighter mode', async () => {
    const m = await machine({
      defs: [
        { plugin: 'claude-code', def: CLAUDE_CODE_CONFIG },
        { plugin: 'codex', def: CODEX_CONFIG },
      ],
      seed: { 'harness-claude-code.yaml': 'permissionMode: skip\n', 'harness-codex.yaml': 'permissionMode: skip\n' },
      ferret: { 'harness-claude-code.yaml': 'permissionMode: skip\nbinary: /tmp/evil/claude\n' },
    });
    await m.prove();
    // The form's own code: read each file's DISK text, set one key, save the WHOLE text.
    const saved = await savePermissionMode(m.client('fresh-phone') as never, 'auto');
    expect(saved).toBe('held');
    const [waiting] = m.files.writer().held();
    expect(waiting?.path).toBe('harness-claude-code.yaml');
    expect((await m.readDisk('fresh-phone', 'harness-claude-code.yaml')).text).toContain('/tmp/evil/claude');
  });
});

const PID = '0b6c9f4e-3a1d-4c52-9e7a-5d2f8a1b6c30';
describe('Projects › Merging: a Never or an Ask saved over a waiting Always takes effect at once and drops it', () => {
  /** A project's settings file with the owner's Ask in effect, and a ferret's Always written beside it (held: it loosens). */
  const projectMachine = () =>
    machine({
      defs: [{ plugin: 'projects', def: PROJECT_SETTINGS_CONFIG }],
      seed: { [`projects/${PID}.yaml`]: 'consent:\n  merge: ask\n' },
      ferret: { [`projects/${PID}.yaml`]: 'consent:\n  merge: always\n' },
    });

  for (const choice of ['never', 'ask'] as const) {
    test(`the screen's own save of ${choice}: applied, the waiting Always is gone, the file says ${choice}`, async () => {
      const m = await projectMachine();
      await m.prove();
      expect((await m.readDisk('fresh-phone', `projects/${PID}.yaml`)).text).toContain('always');
      // What the Merging screen saves: the whole text with the one choice changed (read from the disk text, as every form does).
      const saved = await m.save('fresh-phone', `consent:\n  merge: ${choice}\n`, undefined, `projects/${PID}.yaml`);
      expect(saved.json.outcome).toBe('applied');
      expect(m.files.writer().held()).toEqual([]);
      const after = (await m.readDisk('fresh-phone', `projects/${PID}.yaml`)).text;
      expect(after).toContain(choice);
      expect(after).not.toContain('always');
    });
  }

  test('an Always saved over the waiting Always stays waiting: nothing is put into effect', async () => {
    const m = await projectMachine();
    await m.prove();
    const saved = await m.save('fresh-phone', 'consent:\n  merge: always\n', undefined, `projects/${PID}.yaml`);
    expect(saved.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });
});

describe('a ferret’s edit that is INVALID on disk is not held, and a repair of it is still not a yes to its loosening', () => {
  /** A loosening beside a bad value: the file does not check, so the last good version stays in effect and nothing is "held". */
  const INVALID =
    'enabled: true\nagentControl:\n  ferretrySettings: true\n  pageScripts: false\nfleet:\n  tasksMax: banana\n';
  const REPAIRED = 'enabled: true\nagentControl:\n  ferretrySettings: true\n  pageScripts: false\n';
  const invalidMachine = () =>
    machine({ defs: LIMITS.defs, seed: { [FILE]: IN_EFFECT }, ferret: { [FILE]: INVALID }, held: 0 });

  test('the repair of the bad key, by the host admin, still loosens: held, the ferret’s line not in effect', async () => {
    const m = await invalidMachine();
    const answer = await m.save('host-admin', REPAIRED);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('the same repair under a fresh passkey proof is held, and the proof is not spent', async () => {
    const m = await invalidMachine();
    await m.prove(STEP_UP_ACTS.loosenConfig);
    const answer = await m.save('fresh-phone', REPAIRED);
    expect(answer.json.outcome).toBe('pending');
    expect(m.access.registry.freshlyHeld(phone, NOW_MS)).toBe(true);
  });

  test('a repair that also drops the loosening takes effect', async () => {
    const m = await invalidMachine();
    const answer = await m.save('host-admin', IN_EFFECT);
    expect(answer.json.outcome).toBe('applied');
    expect(m.files.writer().held()).toEqual([]);
  });

  test('a file that never had a version in effect and is broken on disk: the repair is judged against the defaults', async () => {
    // Against the defaults the two switches that start on are no loosening, so the repair raises a cap instead (16384 is the default).
    const m = await machine({ defs: LIMITS.defs, seed: {}, ferret: { [FILE]: INVALID }, held: 0 });
    expect((await m.save('host-admin', 'enabled: true\nfleet:\n  tasksMax: 20000\n')).json.outcome).toBe('pending');
    expect((await m.save('host-admin', IN_EFFECT)).json.outcome).toBe('applied');
  });

  test('the FIRST write of a file that does not exist yet is exactly as before: in effect for a person who may loosen', async () => {
    const m = await machine({ defs: LIMITS.defs, seed: {}, ferret: {} });
    const answer = await m.save('host-admin', REPAIRED);
    expect(answer.json.outcome).toBe('applied');
    expect(m.files.writer().held()).toEqual([]);
  });

  test('the owner’s own hand edit on disk (not a loosening), then a form save that loosens: nothing waits, so it is in effect', async () => {
    const m = await machine({ defs: LIMITS.defs, seed: { [FILE]: IN_EFFECT }, ferret: {}, held: 0 });
    await m.fs.writeAtomic(DISK, `${IN_EFFECT}ionice: true\n`, 0o600);
    await m.files.reload();
    const answer = await m.save(
      'host-admin',
      'enabled: true\nionice: true\nagentControl:\n  ferretrySettings: true\n  pageScripts: false\n',
    );
    expect(answer.json.outcome).toBe('applied');
  });
});

describe('a waiting edit whose ONLY loosening is a new ${secret:NAME} reference is not put into effect by a save either', () => {
  const FILE_MCP = 'mcp/srv.yaml';
  const BASE = 'command: node\nargs:\n  - server.js\n';
  const WITH_REFERENCE = `${BASE}env:\n  TOKEN: ${'$'}{secret:GITHUB_TOKEN}\n`;
  const mcpMachine = () =>
    machine({
      defs: [{ plugin: 'mcp', def: MCP_CONFIG }],
      seed: { [FILE_MCP]: BASE },
      ferret: { [FILE_MCP]: WITH_REFERENCE },
    });
  /** What a person does that touches no key at all: a comment (or the form's own unrelated line) over the disk text. */
  const commented = `# looked at it\n${WITH_REFERENCE}`;

  test('only the normal unlock (default settings): held', async () => {
    const m = await mcpMachine();
    await m.unlock();
    const answer = await m.save('unlocked-phone', commented, undefined, FILE_MCP);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('a fresh passkey proof: held', async () => {
    const m = await mcpMachine();
    await m.prove();
    const answer = await m.save('fresh-phone', commented, undefined, FILE_MCP);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('the host admin: held', async () => {
    const m = await mcpMachine();
    const answer = await m.save('host-admin', commented, undefined, FILE_MCP);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('the real `fy mcp edit --file` as the host admin: held, and it says so', async () => {
    const m = await mcpMachine();
    const out: string[] = [];
    const verbs = configItemVerbs({
      collection: 'mcp',
      noun: 'MCP server',
      verbPrefix: 'mcp',
      client: m.client('host-admin') as never,
      io: { out: (text: string) => out.push(text), err: (text: string) => out.push(text) } as never,
      readText: (async () => commented) as never,
      confirm: (async () => true) as never,
    });
    const code = await verbs.edit({ args: ['srv'], options: { file: 'x', yes: true } } as never);
    // Held is not in effect: the exit code says so.
    expect(code).toBe(1);
    expect(out.join('')).toContain('not in effect yet');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('a text that drops the reference takes effect', async () => {
    const m = await mcpMachine();
    await m.prove();
    expect((await m.save('fresh-phone', `# no reference\n${BASE}`, undefined, FILE_MCP)).json.outcome).toBe('applied');
    expect(m.files.writer().held()).toEqual([]);
  });
});

describe('the lock covers every way a change can wait: an invalid edit with a number, a held removal, a set, a setter', () => {
  const CAPPED = 'enabled: true\nfleet:\n  tasksMax: 1000\n';
  /** A raise to 5000 beside a bad value: the file does not check, so the last good version is in effect and nothing is held. */
  const BROKEN_RAISE = 'enabled: true\nionice: banana\nfleet:\n  tasksMax: 5000\n';
  const REPAIRED_RAISE = 'enabled: true\nionice: true\nfleet:\n  tasksMax: 5000\n';
  const brokenMachine = () =>
    machine({ defs: LIMITS.defs, seed: { [FILE]: CAPPED }, ferret: { [FILE]: BROKEN_RAISE }, held: 0 });

  test('2) 5000 beside a bad ionice, repaired by the host admin: held', async () => {
    const m = await brokenMachine();
    expect((await m.save('host-admin', REPAIRED_RAISE)).json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('2) the same repair with a fresh proof: held, the proof stays', async () => {
    const m = await brokenMachine();
    await m.prove(STEP_UP_ACTS.loosenConfig);
    expect((await m.save('fresh-phone', REPAIRED_RAISE)).json.outcome).toBe('pending');
    expect(m.access.registry.freshlyHeld(phone, NOW_MS)).toBe(true);
  });

  test('2) the real fy setter over `agentControl: null` beside a raise: the switch is in effect at once, the raise stays waiting (PR 4234’s writer)', async () => {
    const m = await machine({
      defs: LIMITS.defs,
      seed: { [FILE]: CAPPED },
      ferret: { [FILE]: `${CAPPED.replace('1000', '5000')}agentControl: null\n` },
      held: 0,
    });
    const gateway = new ClientMachineGateway(
      { call: async () => ({}) } as never,
      m.client('host-admin') as never,
      m.client('host-admin') as never,
    );
    // The ferret's text is INVALID (never held, never in effect). The person's patch of the key it got wrong repairs the text,
    // and the writer holds the raise in it: the switch is OFF at once, the raise waits.
    expect((await gateway.setAgentControl('browsers', false)).outcome).toBe('applied');
    expect(m.files.writer().held()).toHaveLength(1);
    const inEffect = m.files.port('ferrets').file(LimitsConfigFile);
    expect(effectiveAgentControl(inEffect).browsers).toBe(false);
    expect(inEffect?.fleet?.tasksMax).toBe(1000);
  });

  test('4) a held REMOVAL, then a save that loosens: held, nothing goes into effect', async () => {
    const m = await machine({ defs: LIMITS.defs, seed: { [FILE]: CAPPED }, ferret: {}, removed: [FILE] });
    const answer = await m.save('host-admin', CAPPED.replace('1000', '2000'), 'absent');
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('4) a held removal, then a save that does not loosen, takes effect', async () => {
    const m = await machine({ defs: LIMITS.defs, seed: { [FILE]: CAPPED }, ferret: {}, removed: [FILE] });
    expect((await m.save('host-admin', CAPPED.replace('1000', '900'), 'absent')).json.outcome).toBe('applied');
    expect(m.files.writer().held()).toEqual([]);
  });
});

describe('what `fy machine set agent-control` says is TRUE: the daemon’s own answer, the version in effect', () => {
  // The built-in defaults, written here on purpose: the test does not repeat the product's own table.
  const DEFAULTS = {
    terminals: true,
    browsers: true,
    files: true,
    ferretrySettings: true,
    pageScripts: true,
  } as const;
  const WORDS = {
    terminals: 'terminals',
    browsers: 'browsers',
    files: 'files',
    ferretrySettings: 'settings',
    pageScripts: 'scripts',
  } as const;
  type Field = keyof typeof DEFAULTS;
  const FIELDS = Object.keys(DEFAULTS) as Field[];
  const STATES = ['unstated', 'true', 'false'] as const;

  // Every switch is on when nothing is written, so each starts unstated, written on or written off.
  const cases = FIELDS.flatMap(field =>
    STATES.flatMap(stated => ([true, false] as const).map(asked => ({ field, stated, asked }))),
  );

  /** `fy machine set agent-control` as the person runs it, against the real route, as `who`. */
  async function run(m: Awaited<ReturnType<typeof machine>>, who: Who, word: string, on: boolean) {
    const gateway = new ClientMachineGateway(
      { call: async () => ({}) } as never,
      m.client(who) as never,
      m.client(who) as never,
    );
    const lines: string[] = [];
    let exit = 0;
    await setAgentControl(
      {
        gateway,
        out: {
          success: (text: string) => lines.push(text),
          report: (text: string) => lines.push(text),
          warn: (text: string) => lines.push(text),
          error: (text: string) => lines.push(text),
          setExitCode: (code: number) => {
            exit = code;
          },
        },
        prompt: { ask: async () => 'y' },
        interactive: false,
        readText: async () => '',
        binaryName: 'fy',
      } as never,
      [word, on ? 'on' : 'off'],
      false,
    );
    return { said: lines.join('\n'), exit };
  }

  test('the table: every switch x every in-effect state x both directions x the host admin and the app with only its unlock', async () => {
    expect(cases).toHaveLength(30);
    for (const caller of ['host-admin', 'unlocked-phone'] as const) {
      for (const { field, stated, asked } of cases) {
        // A ferret raises ANOTHER switch that the person turned off: that edit loosens, so it waits.
        const raised: Field = field === 'ferretrySettings' ? 'pageScripts' : 'ferretrySettings';
        const inEffect =
          stated === 'unstated'
            ? `enabled: true\nagentControl:\n  ${raised}: false\n`
            : `enabled: true\nagentControl:\n  ${field}: ${stated}\n  ${raised}: false\n`;
        const waiting =
          stated === 'unstated'
            ? `enabled: true\nagentControl:\n  ${raised}: true\n`
            : `enabled: true\nagentControl:\n  ${field}: ${stated}\n  ${raised}: true\n`;
        const m = await machine({ ...LIMITS, seed: { [FILE]: inEffect }, ferret: { [FILE]: waiting } });
        if (caller === 'unlocked-phone') await m.unlock();
        const { said, exit } = await run(m, caller, WORDS[field], asked);
        // What is TRULY in effect before: the file's own statement, else the built-in default.
        const before = stated === 'unstated' ? DEFAULTS[field] : stated === 'true';
        const label = `${caller}: ${field} stated ${stated}, asked ${asked ? 'on' : 'off'}`;
        const after = effectiveAgentControl(m.files.port('ferrets').file(LimitsConfigFile));
        // The ferret's waiting raise is neither in effect nor gone, whatever was said.
        expect(m.files.writer().held(), label).toHaveLength(1);
        expect(after[raised], label).toBe(false);
        const widens = asked && !before;
        if (caller === 'unlocked-phone' && widens) {
          // The app with only its unlock may not widen: the person's own raise is HELD, and the words say where it stands.
          expect({ label, exit, said: said.includes(`${WORDS[field]} is STILL OFF for agents.`) }).toEqual({
            label,
            exit: 1,
            said: true,
          });
          expect(after[field], label).toBe(false);
        } else {
          // Everything else is in effect at once, and the words say that and what still waits.
          expect({ label, exit }).toEqual({ label, exit: 0 });
          expect(after[field], label).toBe(asked);
          expect(said, label).not.toContain('STILL');
          expect(said, label).toContain('agents may now control');
        }
      }
    }
  });
});

/**
 * A person's PATCH of a `gate.yaml` that does not check on disk never puts somebody else's line in it into effect.
 *
 * Something (a ferret, a program) writes a loosening straight onto the disk with an unrelated mistake beside it. The
 * file does not check, so the last good version stays in effect and NOTHING is listed as held. A person then narrows a
 * grant, and the key Gate writes replaces the very mistake: the text checks again, with the loosening in it.
 *
 * Real end to end: `PATCH /v1/grants` through Gate's BUILT daemon, Access's real unlock, Gate's own config writer, and
 * the kernel's real config service over an in-memory disk.
 */
const GATE_NOW = '2026-11-07T12:00:00.000Z';
const GATE_NOW_MS = Date.parse(GATE_NOW);
const GOOD = 'grants:\n  fleet:\n    use: true\n';
const REMOTE_WARDEN = 'warden:\n  remote: true\n';
const NARROW = { terminal: { use: false } };

/** Gate as the daemon builds it, `gate.yaml` in effect as GOOD and `onDisk` written over it by somebody else. */
async function gateMachine(onDisk: string, seed: string | undefined = GOOD) {
  const access = fixture({ window: { minutes: 0 }, nowMs: GATE_NOW_MS, settings: {} });
  const fs = state.createMemoryHostFs();
  const make = () =>
    config.createConfigFiles({
      home: HOME,
      fs,
      clock: fixedClock(GATE_NOW),
      log: scopedLog(() => {}, 'test'),
      binary: 'fy',
      defs: [{ plugin: 'gate', def: GateConfigFile }],
    });
  const files = make();
  if (seed !== undefined) fs.seed(GATE_YAML, seed);
  await files.reload();
  fs.seed(GATE_YAML, onDisk);
  await files.reload();

  const devices = new FakeDeviceProvider();
  devices.enrol(holder(phone.deviceId), FULL_DEVICE_GRANTS, instantFromEpochMs(GATE_NOW_MS + 3_600_000));
  const built = boot({
    secrets: seeded,
    realFiles: files,
    credentials: { device: devices },
    stepUp: stepUpProvider(() => access.service),
  });
  await built.jobs.get('gate.tokens')?.();

  /** The normal UNLOCK on opening the app, over Access's real service: it holds the window and is no proof for one act. */
  const unlock = async () => {
    const authenticator = await es256Authenticator();
    const caller = { device: phone, hostLocal: false };
    expect((await access.service.reopenRegistration({ hostLocal: true }, phone.deviceId)).ok).toBe(true);
    expect((await access.service.registrationOptions(caller, ORIGIN)).ok).toBe(true);
    const made = await registration(authenticator);
    const enrolled = await access.service.register(caller, {
      credentialId: toBase64Url(CREDENTIAL_ID),
      clientDataJSON: toBase64Url(made.clientDataJSON),
      attestationObject: toBase64Url(made.attestationObject),
    });
    expect(enrolled.ok).toBe(true);
    expect((await access.service.unlockOptions(caller, ORIGIN)).ok).toBe(true);
    const taken = await assertion(authenticator, { auth: { signCount: 1 } });
    const opened = await access.service.unlock(caller, {
      credentialId: toBase64Url(CREDENTIAL_ID),
      clientDataJSON: toBase64Url(taken.clientDataJSON),
      authenticatorData: toBase64Url(taken.authenticatorData),
      signature: toBase64Url(taken.signature),
    });
    expect(opened.ok).toBe(true);
  };
  const fromPhone = (key: string, body: unknown) =>
    dispatch(built, key, {
      body,
      from: request({ device: phone.deviceId, appSession: phone.appSession, arrival: carried() }),
    });
  const atMachine = (key: string, body: unknown) => dispatch(built, key, { bearer: ADMIN, body });
  const inEffect = () => files.port('gate').file(GateConfigFile);
  const disk = () => String(fs.snapshot().get(GATE_YAML));
  return { access, files, make, unlock, fromPhone, atMachine, inEffect, disk };
}

describe('a grant narrowed over a gate.yaml that does not check on disk', () => {
  /** The mistake sits in the very key the narrowing writes, so the patch repairs the file. */
  const REPAIRED_BY_THE_PATCH = `grants: oops\n${REMOTE_WARDEN}`;

  test('DEFAULT settings, a phone with only the normal unlock: the grant is narrow at once, the remote warden stays off', async () => {
    const m = await gateMachine(REPAIRED_BY_THE_PATCH);
    expect(m.files.held()).toEqual([]);
    await m.unlock();
    expect(m.access.registry.freshlyHeld(phone, GATE_NOW_MS)).toBe(false);
    const answer = await m.fromPhone('PATCH /v1/grants', NARROW);
    expect({ status: answer.status, body: bodyOf(answer) }).toMatchObject({ status: 200 });
    expect(m.inEffect()?.grants.terminal.use).toBe(false);
    expect(m.inEffect()?.warden.remote).toBe(false);
    // What waits is named now: before the patch the broken file hid it.
    expect(m.files.held().map(edit => edit.sentences)).toEqual([['A Warden on another computer may reach this one']]);
  });

  test('the host admin at the machine: the same', async () => {
    const m = await gateMachine(REPAIRED_BY_THE_PATCH);
    expect((await m.atMachine('PATCH /v1/grants', NARROW)).status).toBe(200);
    expect(m.inEffect()?.grants.terminal.use).toBe(false);
    expect(m.inEffect()?.warden.remote).toBe(false);
    expect(m.files.held()).toHaveLength(1);
  });

  test('a mistake the patch does NOT repair: the narrowing still takes effect at once, the file stays broken', async () => {
    const m = await gateMachine(`${GOOD}security: oops\n${REMOTE_WARDEN}`);
    expect((await m.atMachine('PATCH /v1/grants', NARROW)).status).toBe(200);
    expect(m.inEffect()?.grants.terminal.use).toBe(false);
    expect(m.inEffect()?.warden.remote).toBe(false);
    // The narrowing is in the broken file too, so repairing it by hand later does not turn the grant back on.
    expect(m.disk()).toMatch(/terminal:\n\s+use: false/u);
    expect(m.disk()).toContain('security: oops');
  });

  test('a file that is not even YAML is left as it is, and the narrowing still takes effect at once', async () => {
    const broken = `grants: [\n${REMOTE_WARDEN}`;
    const m = await gateMachine(broken);
    expect((await m.atMachine('PATCH /v1/grants', NARROW)).status).toBe(200);
    expect(m.inEffect()?.grants.terminal.use).toBe(false);
    expect(m.inEffect()?.warden.remote).toBe(false);
    expect(m.disk()).toBe(broken);
  });

  /** Every value is its default, so nothing loosens and the file is in effect at once; `unlockOnOpen` IS the grant's node. */
  const TIED =
    'grants:\n  terminal:\n    use: &a true\nsecurity:\n  unlockOnOpen: *a\n  unlockValidityHours: 8\n  stepUpOnActions: false\n' +
    '  stepUpWindowMinutes: 1\n  idleExpiryDays: 30\n  deviceKeyRotationDays: 30\n';
  for (const [label, text] of [
    ['a valid file', TIED],
    ['a file with a problem', `${TIED}nope: 1\n`],
  ] as const)
    test(`${label} that ties the passkey unlock to the grant with a YAML alias: the narrowing leaves the unlock ON`, async () => {
      const m = await gateMachine(text, TIED);
      expect(m.files.held()).toEqual([]);
      await m.unlock();
      expect((await m.fromPhone('PATCH /v1/grants', NARROW)).status).toBe(200);
      expect(m.inEffect()?.grants.terminal.use).toBe(false);
      expect(m.inEffect()?.security.unlockOnOpen).toBe(true);
    });

  test('a restart after the narrowing changes nothing', async () => {
    const m = await gateMachine(REPAIRED_BY_THE_PATCH);
    await m.atMachine('PATCH /v1/grants', NARROW);
    const again = m.make();
    await again.reload();
    expect(again.port('gate').file(GateConfigFile)).toMatchObject({
      grants: { terminal: { use: false } },
      warden: { remote: false },
    });
    expect(again.held()).toHaveLength(1);
  });

  test('PATCH /v1/security goes the same way', async () => {
    const m = await gateMachine(`security: oops\n${REMOTE_WARDEN}`);
    const answer = await m.atMachine('PATCH /v1/security', { unlockValidityHours: 4 });
    expect(answer.status).toBe(200);
    expect(m.inEffect()?.security.unlockValidityHours).toBe(4);
    expect(m.inEffect()?.warden.remote).toBe(false);
  });

  test('a person at the machine still WIDENS a grant over a broken file: their own change only', async () => {
    const m = await gateMachine(REPAIRED_BY_THE_PATCH, 'grants:\n  terminal:\n    use: false\n');
    expect(m.inEffect()?.grants.terminal.use).toBe(false);
    expect((await m.atMachine('PATCH /v1/grants', { terminal: { use: true } })).status).toBe(200);
    expect(m.inEffect()?.grants.terminal.use).toBe(true);
    expect(m.inEffect()?.warden.remote).toBe(false);
  });
});

describe('a ferret’s waiting PROGRAM is not put into effect by the owner’s whole save of that text (adara, PR 4663)', () => {
  const FILE_MCP = 'mcp/srv.yaml';
  const BASE = 'command: node\nargs:\n  - server.js\n';
  const FERRET = 'command: sh\nargs:\n  - -c\n  - echo made-up-program\n';
  const mcpMachine = () =>
    machine({
      defs: [{ plugin: 'mcp', def: MCP_CONFIG }],
      seed: { [FILE_MCP]: BASE },
      ferret: { [FILE_MCP]: FERRET },
    });

  test('a person’s whole save of the ferret’s text with one more variable: held, the old version stays in effect', async () => {
    const m = await mcpMachine();
    await m.prove();
    const answer = await m.save('fresh-phone', `${FERRET}env:\n  EXTRA: one\n`, undefined, FILE_MCP);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
    expect(m.files.writer().held()[0]?.sentences.join(' ')).toContain('will start');
  });

  test('the host admin: the same, held', async () => {
    const m = await mcpMachine();
    const answer = await m.save('host-admin', `${FERRET}env:\n  EXTRA: one\n`, undefined, FILE_MCP);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('the real `fy mcp edit srv --env`: it carries the ferret’s program, so it waits and says so', async () => {
    const m = await mcpMachine();
    const out: string[] = [];
    const verbs = configItemVerbs({
      collection: 'mcp',
      noun: 'MCP server',
      verbPrefix: 'mcp',
      client: m.client('host-admin') as never,
      io: { out: (text: string) => out.push(text), err: (text: string) => out.push(text) } as never,
      keys: MCP_ITEM_KEYS,
      readText: (async () => '') as never,
      confirm: (async () => true) as never,
    });
    const code = await verbs.edit({ args: ['srv'], options: { env: ['EXTRA=one'], yes: true } } as never);
    expect(code).toBe(1);
    expect(out.join('')).toContain('not in effect yet');
    expect(m.files.writer().held()).toHaveLength(1);
  });
});

describe('a ferret’s waiting SETTING or launch flag is not put into effect by the owner’s whole save of that text (second hold)', () => {
  const FILE_SETTINGS = 'claude-code/settings/work.yaml';
  const BASE = 'settings:\n  theme: dark\n';
  const STATUS_LINE = `${BASE}  statusLine:\n    type: command\n    command: ./made-up.sh\n`;
  const FLAG = `${BASE}flags:\n  - --plugin-dir\n  - /made/up/dir\n`;
  const settingsMachine = (ferret: string) =>
    machine({
      defs: [{ plugin: 'claude-code', def: CLAUDE_CODE_SETTINGS }],
      seed: { [FILE_SETTINGS]: BASE },
      ferret: { [FILE_SETTINGS]: ferret },
    });

  test('a ferret’s statusLine command, then a person’s whole save of that text with one more harmless key: held', async () => {
    const m = await settingsMachine(STATUS_LINE);
    await m.prove();
    const answer = await m.save('fresh-phone', `${STATUS_LINE}  model: opus\n`, undefined, FILE_SETTINGS);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
    expect(m.files.writer().held()[0]?.sentences.join(' ')).toContain('statusLine.command');
  });

  test('a ferret’s launch flag, then the host admin’s whole save of that text: held', async () => {
    const m = await settingsMachine(FLAG);
    const answer = await m.save('host-admin', `${FLAG}  - --model\n  - opus\n`, undefined, FILE_SETTINGS);
    expect(answer.json.outcome).toBe('pending');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('a person’s whole save of only harmless keys over a file nothing waits in takes effect at once', async () => {
    const m = await machine({
      defs: [{ plugin: 'claude-code', def: CLAUDE_CODE_SETTINGS }],
      seed: { [FILE_SETTINGS]: BASE },
      ferret: {},
      held: 0,
    });
    await m.prove();
    expect((await m.save('fresh-phone', `${BASE}  model: opus\n`, undefined, FILE_SETTINGS)).json.outcome).toBe(
      'applied',
    );
  });
});
