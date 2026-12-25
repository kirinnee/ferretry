/**
 * ARIES ROUND-W PROBE (throwaway; never merged). The real one-press route over the real stack, on a MADE-UP home, as the test
 * `one-press-act.test.ts` builds it, plus: the page's OWN patch builder (`wardenConfigPatchFrom`), a hook on every write (to
 * "kill" the daemon at every write of one save), and snapshots of the home that the LIVE tree reads afterwards (`w-live.ts`).
 * Only made-up names and values. The plan file lives in the kernel's in-memory state folder with the tree's own declaration.
 */
import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError, headersFrom, queryFrom, type ApiRequest } from '@ferretry/kernel/contract';
import { config, currentActor, currentStanding, runInCall, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { MemoryStateFolder } from '../../../../core/kernel/testing/index.ts';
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
import { WARDEN_ONE_PRESS } from '../../contract/state.ts';
import { ConfigWardenConfigStore } from '../../daemon/adapters/index.ts';
import { applyWardenConfigPatch, parseWardenConfigPatch } from '../../daemon/lib/config.ts';
import { wardenRoutes } from '../../daemon/routes.ts';
import { wardenConfigPatchFrom } from '../../app/features/warden/warden-settings-model.ts';
import { unfinishedLine } from '../../app/features/warden/warden-marks-model.ts';

const NOW_MS = Date.parse('2026-12-25T12:00:00.000Z');
const HOME = '/home/fy';
const ROUTE = 'PATCH /v1/warden/config';
const WARDEN_DISK = `${HOME}/config/warden.yaml`;
const OUT = process.env.W_DUMP ?? '/tmp/w-dump';
mkdirSync(OUT, { recursive: true });

const WARDEN_TEXT =
  'enabled: true\n# my own notes stay\nautoMove:\n  enabled: false\ncaps:\n  jevUsdPerDay: 0.05\n  investigationUsdPerDay: 0.1\n  maxInvestigationsPerHour: 1\n';
const SEED: Readonly<Record<string, string>> = {
  [`${HOME}/config/warden.yaml`]: WARDEN_TEXT,
  [`${HOME}/config/logins/alpha.yaml`]: 'harness: claude-code\n# alpha note stays\n',
  [`${HOME}/config/logins/beta.yaml`]: 'harness: claude-code\n',
};

type Hook = (kind: string, path: string) => Promise<void>;

interface Start {
  readonly entries?: Readonly<Record<string, string>>;
  readonly plan?: string | undefined;
  readonly hook?: Hook;
}

async function machine(start: Start = {}) {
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
  const unlock = async () => {
    expect((await access.service.unlockOptions(caller, ORIGIN)).ok).toBe(true);
    expect((await access.service.unlock(caller, await signed())).ok).toBe(true);
  };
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
  // Every write the save makes goes through the hook first: the hook may never answer ("the daemon was killed right here").
  const hook = start.hook ?? (async () => undefined);
  for (const name of ['writeAtomic', 'appendLine', 'appendText', 'remove', 'rename'] as const) {
    const real = (fs as any)[name].bind(fs);
    (fs as any)[name] = async (...args: unknown[]) => {
      await hook(name, String(args[0]));
      return real(...args);
    };
  }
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
    judge: input =>
      gate.judgeConfigWrite({ ...input, actor: currentActor(), standing: currentStanding() } as never) === 'apply',
  });
  const seeded = start.entries ?? SEED;
  for (const [path, text] of Object.entries(seeded)) (fs as any).seed(path, text, 0o600);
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
  let minted = 0;
  const changeService = new LoginChangeService({
    files: () => logins.collection(LOGINS_CONFIG as never) as never,
    etag: id => logins.etag(LOGINS_CONFIG, id),
    presets: async () => [],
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
  // The plan file: the kernel's in-memory `state/warden/one-press.json` with the tree's own declaration (format stamp, schema).
  const folder = new MemoryStateFolder(() => NOW_MS);
  if (start.plan !== undefined) folder.plant(WARDEN_ONE_PRESS, start.plan);
  const sp = folder.port([WARDEN_ONE_PRESS]);
  const kernel = {
    config: { file: (def: never) => warden.file(def) },
    state: {
      read: (def: any) => (sp as any).read(def),
      update: async (def: any, next: any) => {
        await hook('plan', String(def.path));
        return (sp as any).update(def, next);
      },
    },
    clock: { nowMs: () => NOW_MS },
  };
  const uses = {
    logins: { current: () => ({ list: async () => ({ logins: ids.map(id => ({ id, allowAutoMove: marked(id) })) }) }) },
    loginChanges: { current: () => changes },
  };
  const handlers = wardenRoutes(subsystem as never, { mayTouch: () => false } as never, undefined, { kernel, uses } as never);
  const route = await declaredRoute(ROUTE);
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
      return { status: decision.response.status, json: JSON.parse(String(decision.response.body)) as Record<string, any> };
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
  const disk = (path: string): string => String((fs as any).snapshot().get(path) ?? '');
  const read = async () => {
    const answer = await handlers['GET /v1/warden/config']({ request: {} as never, params: new Map() } as never);
    return JSON.parse(answer.body) as Record<string, any>;
  };
  const dump = (name: string) => {
    const snap = Object.fromEntries((fs as any).snapshot() as Map<string, string>);
    const plan = folder.raw(WARDEN_ONE_PRESS);
    writeFileSync(join(OUT, `${name}.json`), JSON.stringify({ fs: snap, plan: plan ?? null }));
  };
  return { unlock, prove, save, read, marked, warden, disk, fs, folder, files, dump };
}

const say = (...parts: unknown[]) => console.log('[W]', ...parts);
const keyIn = (text: string) => /nearLimitPercent/.test(text);
const fileSummary = (m: Awaited<ReturnType<typeof machine>>) =>
  `warden.yaml has nearLimitPercent=${keyIn(m.disk(WARDEN_DISK))}; alpha.yaml has nearLimitPercent=${keyIn(m.disk(`${HOME}/config/logins/alpha.yaml`))}; ` +
  `in effect: layers.llm=${(m.warden.file(WARDEN_CONFIG) as WardenFile).layers?.llm}, caps.jev=${(m.warden.file(WARDEN_CONFIG) as WardenFile).caps?.jevUsdPerDay}, waitMinutes=${(m.warden.file(WARDEN_CONFIG) as WardenFile).autoMove?.waitMinutes}; alpha marked=${m.marked('alpha')} beta marked=${m.marked('beta')}`;
const stepsOf = (json: Record<string, any>) =>
  json.onePress === undefined
    ? 'no onePress report'
    : `unfinished=${json.onePress.unfinished}: ` +
      (json.onePress.files as { file: string; status: string }[]).map(f => `${f.file}=${f.status}`).join(', ');
const pageWords = (json: Record<string, any>) =>
  unfinishedLine(json.onePress, [
    { id: 'alpha', label: 'alpha' },
    { id: 'beta', label: 'beta' },
  ] as never) ?? '(page says nothing: nothing unfinished)';

/** What the page does: the base is the view the page holds, the draft is its form, the patch is the page's OWN builder. */
const pagePatch = async (m: Awaited<ReturnType<typeof machine>>, change: (base: any) => any) => {
  const view = await m.read();
  const base = view.config;
  const draft = change(structuredClone(base));
  return { patch: wardenConfigPatchFrom(base, draft) as Record<string, unknown>, base };
};

describe('round W: warden.yaml and logins/*.yaml saved by the one-press save', () => {
  test('1 own save by the page (settings + mark), 2 caps-only, 3 untouched', async () => {
    // (1) THE PAGE'S OWN SAVE: caps tightened, a wait changed, an AI layer on (a loosening), the near-limit number touched in the
    // draft (the page has no field for it: the builder must drop it), and alpha's mark given.
    {
      const m = await machine();
      await m.prove(STEP_UP_ACTS.loosenConfig);
      const { patch, base } = await pagePatch(m, b => {
        b.caps.jevUsdPerDay = 0.04;
        b.autoMove.waitMinutes = 12;
        b.autoMove.nearLimitPercent = 90;
        b.layers.llm = true;
        return b;
      });
      say('1 page view carries nearLimitPercent =', base.autoMove.nearLimitPercent, '| the page patch =', JSON.stringify(patch), '| patch names nearLimitPercent =', keyIn(JSON.stringify(patch)));
      const answer = await m.save({ ...patch, autoMoveLogins: { allow: ['alpha'], stop: [] } });
      say('1 own save: status', answer.status, '| held =', JSON.stringify(answer.json.held ?? null), '|', stepsOf(answer.json));
      say('1 own save:', fileSummary(m));
      say('1 warden.yaml now:\n' + m.disk(WARDEN_DISK) + '--- alpha.yaml now:\n' + m.disk(`${HOME}/config/logins/alpha.yaml`));
      m.dump('A-own-save');
      // Then a second press: take the mark away and tighten (no proof needed).
      const p2 = await pagePatch(m, b => {
        b.caps.investigationUsdPerDay = 0.05;
        return b;
      });
      const second = await m.save({ ...p2.patch, autoMoveLogins: { allow: [], stop: ['alpha'] } });
      say('1b second press (stop mark + tighter cap): status', second.status, '|', stepsOf(second.json), '|', fileSummary(m));
      m.dump('A2-stop-mark');
    }
    // (2) CAPS-ONLY by the page: tighter (applies at once), then raised with NO proof (held).
    {
      const m = await machine();
      await m.unlock();
      const tight = await pagePatch(m, b => {
        b.caps.jevUsdPerDay = 0.04;
        return b;
      });
      const before = m.disk(WARDEN_DISK);
      const a = await m.save(tight.patch);
      say('2 caps-only tighter: patch', JSON.stringify(tight.patch), '| status', a.status, '|', fileSummary(m));
      say('2 warden.yaml now:\n' + m.disk(WARDEN_DISK));
      say('2 other lines unchanged (notes kept) =', m.disk(WARDEN_DISK).includes('# my own notes stay'), '; before had key =', keyIn(before));
      m.dump('B-caps-tight');
      const raised = await pagePatch(m, b => {
        b.caps.jevUsdPerDay = 0.5;
        return b;
      });
      const r = await m.save(raised.patch);
      say('2b caps-only RAISED with no fresh proof: status', r.status, '| code', r.json.code ?? '-', '| held', JSON.stringify(r.json.held ?? null), '|', fileSummary(m));
      m.dump('B2-caps-raised-noproof');
    }
    // (3) UNTOUCHED: a home that was only read; a save that names marks only (settings file not written); the page's patch of a draft equal to the base.
    {
      const m = await machine();
      say('3 only started + read: warden.yaml byte for byte the seed =', m.disk(WARDEN_DISK) === WARDEN_TEXT, '| alpha.yaml same =', m.disk(`${HOME}/config/logins/alpha.yaml`) === SEED[`${HOME}/config/logins/alpha.yaml`]);
      const same = await pagePatch(m, b => b);
      say('3 page patch of an untouched draft =', JSON.stringify(same.patch));
      await m.prove(STEP_UP_ACTS.loosenConfig);
      const answer = await m.save({ autoMoveLogins: { allow: ['alpha'], stop: [] } });
      say('3 marks-only save: status', answer.status, '|', stepsOf(answer.json), '| warden.yaml byte for byte the seed =', m.disk(WARDEN_DISK) === WARDEN_TEXT, '|', fileSummary(m));
      say('3 alpha.yaml now:\n' + m.disk(`${HOME}/config/logins/alpha.yaml`));
      m.dump('C-marks-only');
      const c = await machine();
      c.dump('C0-untouched');
    }
  }, 120_000);

  test('4 the daemon killed at EVERY write of one save (settings + mark), then a new daemon over the same files', async () => {
    const body = (patch: Record<string, unknown>) => ({ ...patch, autoMoveLogins: { allow: ['alpha'], stop: [] } });
    // A dry run lists the writes of the save in order.
    const ops: string[] = [];
    let armed = false;
    {
      const m = await machine({
        hook: async (kind, path) => {
          if (armed) ops.push(`${kind} ${path.replace(HOME, '~')}`);
        },
      });
      await m.prove(STEP_UP_ACTS.loosenConfig);
      const { patch } = await pagePatch(m, b => {
        b.caps.jevUsdPerDay = 0.04;
        b.layers.llm = true;
        return b;
      });
      armed = true;
      const done = await m.save(body(patch));
      armed = false;
      say('4 the whole save writes', ops.length, 'times:', JSON.stringify(ops), '| status', done.status);
    }
    for (let kill = 0; kill <= ops.length; kill += 1) {
      let seen = 0;
      let reached: () => void = () => undefined;
      const hit = new Promise<void>(resolve => (reached = resolve));
      let live = false;
      const m = await machine({
        hook: async () => {
          if (!live) return;
          const at = seen;
          seen += 1;
          if (at === kill) {
            reached();
            await new Promise<never>(() => undefined);
          }
        },
      });
      await m.prove(STEP_UP_ACTS.loosenConfig);
      const { patch } = await pagePatch(m, b => {
        b.caps.jevUsdPerDay = 0.04;
        b.layers.llm = true;
        return b;
      });
      live = true;
      const finished = m.save(body(patch)).then(() => 'finished');
      const how = await Promise.race([hit.then(() => 'killed'), finished]);
      live = false;
      const label = kill < ops.length ? `killed BEFORE write ${kill + 1}/${ops.length} (${ops[kill]})` : 'not killed (after the last write)';
      const snap = Object.fromEntries((m.fs as any).snapshot() as Map<string, string>);
      const plan = m.folder.raw(WARDEN_ONE_PRESS);
      // The first daemon is gone. A NEW daemon over the same files:
      const second = await machine({ entries: snap, plan });
      const page = await second.read();
      say(`4 K${kill} ${label} [${how}]`);
      say(`   new daemon reads: ${stepsOf(page)}`);
      say(`   page words: ${pageWords(page)}`);
      say(`   files: ${fileSummary(second)}; held=${JSON.stringify(page.held ?? null)}`);
      const issues = JSON.stringify((second.files as any).status()).slice(0, 400);
      say(`   kernel status: ${issues}`);
      writeFileSync(join(OUT, `K${kill}.json`), JSON.stringify({ fs: snap, plan: plan ?? null }));
      // A second press that finishes the work: does the page then say nothing is unfinished?
      await second.prove(STEP_UP_ACTS.loosenConfig);
      const again = await pagePatch(second, b => {
        b.caps.jevUsdPerDay = 0.04;
        b.layers.llm = true;
        return b;
      });
      const redo = await second.save(body(again.patch));
      const after = await second.read();
      say(`   press again: status ${redo.status} |`, stepsOf(redo.json), `| then page: ${pageWords(after)} |`, fileSummary(second));
    }
  }, 240_000);
});
