/**
 * A START RIGHT AFTER THE DAEMON STARTED AGAIN is handed the models its login has, not the ones built into the release
 * (measured 2026-12-23 on a GLM key: 3 of 6 restarts wrote `glm-5.4` over a row that serves `glm-5.3`, and it stayed).
 *
 * Logins answers the built-in model catalogs until it has read the published one, and then says `logins.models-changed`. The
 * publish the daemon does after start ran beside that read, so whichever was first decided the rows. Now that publish keeps the
 * MODELS a row was last published with while only the built-in catalog is known, 3 seconds at the most (`last-row.ts`), and
 * writes all else at once: what was changed while the daemon was stopped is what the first start runs on. The order is held
 * here: the published catalog is there when the test says so, and the jobs run on the real JobRunner over a driven clock.
 */
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LaunchPart, LaunchPartSource, RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { HookDecision } from '@ferretry/kernel/contract';
import { LoginPaused } from '@ferretry/plugin-usage/contract';
import { fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import { LoginChanged, ModelCatalogSourcesSchema, ModelsChanged } from '@ferretry/plugin-logins/contract';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { JobRunner } from '../../../../../core/kernel/host/jobs.ts';
import { hostAssembly, runtimesDaemon } from '../../../daemon/index.ts';
import type { FleetManifest } from '../../../daemon/lib/manifest.ts';
import { settingsOwners } from '../../support/settings-owners.ts';
import type { ModelCatalog } from '../../../daemon/lib/models/schema.ts';
import { builtInModelCatalogs } from '../../unit/lib/fixtures/built-ins.ts';
import { cleanupWorlds, fleetWorld } from '../../unit/support/fleet-world.ts';

setDefaultTimeout(60_000);

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  await cleanupWorlds();
});

const ADDRESS = 'https://glm.example.test/anthropic';
/** What a login of this company has, as the published catalog says. */
const PUBLISHED = {
  ANTHROPIC_MODEL: 'glm-5.3',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
  // The catalogs built into the release pin no such slot.
  CLAUDE_CODE_SUBAGENT_MODEL: 'glm-5.3-flash',
};

/** The models another company's login has, whatever the release or the published catalog says of the first one. */
const OTHER = {
  ANTHROPIC_MODEL: 'other-1',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'other-1',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'other-1',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'other-1',
};
/** The model variables of a launch, and nothing else of it. */
const modelsOf = (env: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(env ?? {}).filter(([name]) => name in PUBLISHED));

const COMPANIES = {
  glm: { preset: 'zai-glm', address: ADDRESS },
  other: { preset: 'other-key', address: 'https://other.example.test/anthropic' },
  /** A model server on this computer: what it has is known at once, from itself. */
  local: { preset: 'local-key', address: 'http://localhost:11434' },
};
type Company = keyof typeof COMPANIES | 'none';

const variables = { claude: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'API_TIMEOUT_MS'] };
const sourcesWith = (zai: ModelCatalog) => {
  const best = zai.claude?.models[0];
  if (zai.claude === undefined || best === undefined) throw new Error('the zai fixture has no models');
  const other = {
    ...zai,
    id: 'other',
    label: 'Other',
    claude: {
      ...zai.claude,
      tiers: { opus: 'other-1', sonnet: 'other-1', haiku: 'other-1' },
      models: [{ ...best, id: 'other-1', label: 'Other 1', default: true }],
    },
  };
  const local = {
    ...zai,
    id: 'local',
    label: 'Local',
    detect: 'ollama',
    claude: {
      ...zai.claude,
      tiers: undefined,
      models: ['here-1', 'here-2'].map(id => ({ ...best, id, label: id, default: id === 'here-1' })),
    },
  };
  return ModelCatalogSourcesSchema.parse({
    catalogs: { zai, other, local },
    presets: [
      { id: 'local-key', catalog: 'local', variables },
      { id: 'zai-glm', catalog: 'zai', variables },
      { id: 'other-key', catalog: 'other', variables },
    ],
  });
};

/** The published catalog (`glm-5.3`), and the one built into the release: a newer model, its default and in its slots. */
function catalogs() {
  const zai = builtInModelCatalogs().zai;
  const claude = zai?.claude;
  const best = claude?.models.find(model => model.default);
  if (zai === undefined || claude === undefined || best === undefined)
    throw new Error('the zai fixture has no default');
  const release = (older: typeof claude.models) =>
    sourcesWith({
      ...zai,
      claude: {
        ...claude,
        tiers: { ...claude.tiers, opus: 'glm-5.4', sonnet: 'glm-5.4' },
        models: [{ ...best, id: 'glm-5.4', label: 'GLM-5.4' }, ...older.map(model => ({ ...model, default: false }))],
      },
    });
  return {
    published: sourcesWith({
      ...zai,
      origin: 'published',
      claude: { ...claude, tiers: { ...claude.tiers, subagent: 'glm-5.3-flash' } },
    }),
    builtIn: release(claude.models),
    /** A release that does not know the model the logins run on. */
    unaware: release(claude.models.filter(model => model !== best)),
    /** Logins could not say. */
    none: ModelCatalogSourcesSchema.parse({ catalogs: {}, presets: [] }),
  };
}

const key = (id: string, { preset, address }: (typeof COMPANIES)['glm']) =>
  sampleLogin(id, {
    store: 'environment',
    environment: {
      preset: { id: preset, label: 'A company', docs: 'https://example.test' },
      variables: [{ name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: address }],
      quotaSource: 'none',
      missingSecrets: [],
      test: { available: false, reason: 'not here' },
    },
  } as never);

type Decide = (input: unknown) => Promise<HookDecision>;

/** A computer with two GLM logins: `glm` has the runtime Ferretry makes, `own` one of the owner's with a profile of theirs. */
async function computer() {
  const known = catalogs();
  // Read live, so an edit made while the daemon is stopped is what it finds at its next start.
  const config = {
    runtimes: { 'my-own': { login: 'own', profile: 'mine' } } as Record<string, unknown>,
    profiles: { mine: { contents: ['modelSets/mine', 'settings/mine'] }, quick: { contents: ['modelSets/quick'] } },
    // Names no model of the company's, so the runtime runs the catalog's default.
    'model-sets': {
      mine: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' },
      quick: { models: ['glm-5.3-flash'], default: 'glm-5.3-flash' },
    } as Record<string, unknown>,
  };
  /** The settings of the profile `mine`: the variables it gives every launch. */
  const settings: { env: Record<string, string> } = { env: { A_FLAG: '1' } };
  const world = await fleetWorld();
  const manifestPath = join(world.fleet, 'manifest.json');
  const clock = fixedClock();
  const logins = fakeLogins([]);
  /** The logins of the computer, each with the company its key is of; `none` is a sign-in, for which Claude Code picks by itself. */
  const setLogins = (companies: Record<string, Company>): void => {
    const keys = Object.entries(companies).flatMap(([id, company]) =>
      company === 'none' ? [] : [{ id, company: COMPANIES[company] }],
    );
    logins.setLogins([
      ...keys.map(({ id, company }) => key(id, company)),
      ...Object.keys(companies).flatMap(id => (companies[id] === 'none' ? [sampleLogin(id)] : [])),
    ]);
    logins.setTemplates(
      keys.map(({ id, company }) => ({
        kind: 'templates' as const,
        id,
        harness: 'claude-code' as const,
        preset: company.preset,
        env: { ANTHROPIC_BASE_URL: company.address, ANTHROPIC_AUTH_TOKEN: '${secret:THE_KEY}' },
      })),
    );
  };
  setLogins({ glm: 'glm', own: 'glm' });
  /** The catalogs Logins answers now, with what the model server on this computer said it has. */
  const answers = (catalogs: keyof typeof known, installed: readonly string[] = ['here-1', 'here-2']): void => {
    const ollama = {
      provider: 'ollama',
      baseUrl: COMPANIES.local.address,
      state: 'found',
      models: installed.map(id => ({ id, label: id })),
      checkedAt: clock.now(),
      message: 'Found them.',
      pullCommand: 'ollama pull here-1',
    };
    logins.setModelSources(ModelCatalogSourcesSchema.parse({ ...known[catalogs], local: { ollama } }));
  };
  const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };
  /** Every job run and publish that began, so a test goes on only once all of them have ended. */
  const begun = new Set<Promise<unknown>>();
  /** What becomes of a publish from the files. One that never ends is not waited for by the test either. */
  const publishing = { ends: 'well' as 'well' | 'failed' | 'never' };
  const track = <T>(run: Promise<T>): Promise<T> => {
    if (publishing.ends === 'never') return run;
    begun.add(run);
    const over = () => void begun.delete(run);
    void run.then(over, over);
    return run;
  };
  let runner = new JobRunner(clock, silent as never);
  let hooks: Record<string, unknown> = {};
  const daemon = runtimesDaemon(ctx => {
    runner = new JobRunner(clock, silent as never);
    const jobs = runner.portFor('runtimes');
    ctx.kernel.jobs.add = spec => jobs.add({ ...spec, run: signal => track(spec.run(signal)) });
    ctx.kernel.jobs.kick = id => jobs.kick(id);
    const assembly = hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never);
    const catalog = new Proxy(assembly.catalog, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== 'function') return value;
        if (property !== 'publishFromFiles' && property !== 'publishMissing') return value.bind(target);
        return async (...asked: unknown[]) => {
          if (publishing.ends === 'never') return await new Promise(() => {});
          if (publishing.ends === 'failed') throw new Error('the disk is full');
          return await track(Promise.resolve(value.apply(target, asked)));
        };
      },
    });
    return { ...assembly, catalog };
  });
  let host = await testHost({
    plugins: [
      ...settingsOwners(() => ({ mine: { harness: 'claude', ...settings } })),
      {
        ...daemon,
        build(ctx) {
          const half = daemon.build?.(ctx as Parameters<NonNullable<typeof daemon.build>>[0]);
          if (half === undefined) throw new Error('the runtimes daemon has no build');
          hooks = half.hooks as Record<string, unknown>;
          return half;
        },
      },
    ],
    fakes: {
      ferrets: new FakeFerrets(),
      logins,
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: new StandInAdmission(() => ownerStanding()),
    clock,
    config,
    ownerHome: world.person,
    executables: ['/fixture/bin/claude'],
    searchPath: '/fixture/bin',
    spawn: () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }) as never,
  });
  hosts.push(host);

  const quiet = async (): Promise<void> => {
    do {
      await Promise.allSettled([...begun]);
      await host.settle();
      await new Promise<void>(resolve => setImmediate(resolve));
    } while (begun.size > 0);
  };
  /** Time passes, and all it set off ends. */
  const pass = async (ms: number): Promise<void> => {
    await clock.advance(ms);
    await quiet();
  };
  /** The daemon's jobs begin: what it does in the first moment, and nothing later. */
  const begin = async (): Promise<void> => {
    runner.start();
    await new Promise<void>(resolve => setImmediate(resolve));
    await pass(0);
  };
  const manifest = async () => await readFile(manifestPath, 'utf8');
  const rows = async () => (JSON.parse(await manifest()) as FleetManifest).accounts;
  /**
   * One start, in the order Ferrets asks: which runtime, may it start, what is it launched with. `between` runs after the
   * start was allowed.
   */
  const start = async (runtime: string, between: () => Promise<void> = async () => {}, by = 'owner') => {
    const answer = await (hooks['runtime.start:runtimes'] as RuntimeStartSource).resolve(
      runtime,
      undefined,
      'interactive',
    );
    if (!answer.ok) return { refused: answer.sentence };
    const ask = { ferret: 'f1', harness: answer.harness, runtime, login: answer.login };
    const decision = await (hooks['start.decide'] as Decide)({
      ...ask,
      name: 'a',
      role: 'lead',
      folder: '/work/a',
      by,
    });
    if (!decision.allow) return { refused: decision.reason };
    await between();
    const source = (hooks['launch.parts'] as () => { item: LaunchPartSource }[])()[0];
    if (source === undefined) throw new Error('no launch source');
    const parts: readonly LaunchPart[] = await source.item.parts(ask as never);
    const env: Record<string, string> = Object.assign({}, ...parts.map(part => (part.kind === 'env' ? part.env : {})));
    return { env };
  };
  return {
    config,
    settings,
    publishing,
    setLogins,
    start,
    /** The automatic resume after a restart: it asks once whether the runtime can serve, starts, and gives up on any no. */
    resume: async (runtime: string) => {
      const ask = { ask: 'runtime', ferret: 'f1', harness: 'claude-code', runtime };
      const decision = await (hooks['auto-resume.decide'] as Decide)(ask);
      return decision.allow ? await start(runtime, undefined, 'resume') : { refused: decision.reason };
    },
    begin,
    pass,
    manifest,
    rows,
    /** Logins has read the published catalog and says so, and all that sets off ends. */
    publishedRead: async (): Promise<void> => {
      answers('published');
      host.emit(ModelsChanged, {});
      await quiet();
    },
    /** The model server on this computer has these models now, and all that sets off ends. */
    installedNow: async (...installed: string[]): Promise<void> => {
      answers('builtIn', installed);
      host.emit(ModelsChanged, {});
      await quiet();
    },
    /** Logins has read a login's own model list, or the local models: it says so with the same event. */
    modelListRead: () => host.emit(ModelsChanged, {}),
    loginMoved: () => host.emit(LoginChanged, { loginId: 'glm' as never, change: 'edited' }),
    budgetHeld: () => host.emit(LoginPaused, { login: 'glm' as never, level: 'over_hard', period: 'daily' }),
    /** The owner's runtime files, edited while the daemon runs. */
    editRuntimes: () => host.setConfig('runtimes', config.runtimes),
    checkAgain: async () =>
      expect((await host.request('GET', '/v1/runtimes/setup/scan', { query: { fresh: '1' } })).status).toBe(200),
    installTool: async () =>
      expect(
        (await host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['claude-code'] } }))
          .status,
      ).toBe(200),
    damage: async () => await writeFile(manifestPath, '{"version":1,"gener'),
    quiet,
    /** A person's change in Settings, as they see it before their Apply. */
    propose: async (change: unknown): Promise<string> => {
      return (await host.request('POST', '/v1/runtimes/proposals', { body: { change } })).json<{ id: string }>().id;
    },
    apply: async (id: string): Promise<void> => {
      expect((await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} })).status).toBe(200);
    },
    /** The daemon starts again on the same home, where Logins answers the release's own catalogs until it has read the published one. */
    restart: async (release: 'builtIn' | 'unaware' | 'none' = 'builtIn'): Promise<void> => {
      answers(release);
      hosts.splice(hosts.indexOf(host), 1);
      host = await host.restart();
      hosts.push(host);
    },
    slots: async () => (await rows()).map(row => row.launchEnv?.ANTHROPIC_DEFAULT_OPUS_MODEL),
    wrapper: async (name: string) => await readFile(join(world.fleet, 'bin', name), 'utf8'),
    /** Which file each published name is, and when it was last written. */
    files: async () => {
      const paths = ['manifest.json', ...(await readdir(join(world.fleet, 'bin'))).map(name => join('bin', name))];
      return await Promise.all(
        paths.toSorted().map(async path => {
          const { ino, mtimeNs } = await lstat(join(world.fleet, path), { bigint: true });
          return `${path} ${ino} ${mtimeNs}`;
        }),
      );
    },
  };
}

/** The home as the last run of the daemon left it: its rows made from the published catalog. */
async function usedComputer(before: (it: Awaited<ReturnType<typeof computer>>) => void = () => {}) {
  const it = await computer();
  before(it);
  await it.publishedRead();
  await it.begin();
  await it.pass(3_000);
  return it;
}

test('started again, and a ferret at once: it asks for the models its login has', async () => {
  const it = await usedComputer();
  const rows = await it.manifest();
  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  await it.restart();
  // It waits for nothing the daemon does after its start.
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);

  await it.begin();

  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
  expect((await it.start('my-own')).env).toMatchObject(PUBLISHED);
  expect(await it.manifest()).toBe(rows);
});

test('the published catalog says what the rows already say: no wrapper and no manifest is written, at once or later', async () => {
  const it = await usedComputer();
  const files = await it.files();
  await it.restart();

  await it.begin();
  await it.publishedRead();
  await it.pass(3_000);

  expect(files).toHaveLength(3);
  expect(await it.files()).toEqual(files);
});

/** What asks for a publish by itself. The last two ask only for a runtime that has no row. */
const ASKERS = {
  "a login's own model list": it => it.modelListRead(),
  'a login that moved': it => it.loginMoved(),
  'a login its budget holds': it => it.budgetHeld(),
  'an edited file': it => it.editRuntimes(),
  '"Check again"': it => it.checkAgain(),
  'the launch gate': async it => expect((await it.start('my-second')).refused).toContain('my-second was not started'),
} satisfies Record<string, (it: Awaited<ReturnType<typeof computer>>) => unknown>;

test.each(Object.entries(ASKERS))(
  'in the first moment a publish leaves the models of the last rows: %s',
  async (who, ask) => {
    const it = await usedComputer();
    const files = await it.files();
    const second = ['"Check again"', 'the launch gate'].includes(who);
    await it.restart();
    await it.begin();
    if (second) it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };

    await ask(it);
    await it.quiet();

    // A runtime with no row has no models of its own yet: it gets the release's, as at any time.
    if (second) expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3', 'glm-5.4']);
    else expect(await it.files()).toEqual(files);
    expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
    await it.publishedRead();
    expect(await it.slots()).toEqual(second ? ['glm-5.3', 'glm-5.3', 'glm-5.3'] : ['glm-5.3', 'glm-5.3']);
  },
);

/** What an owner changes while the daemon is stopped, and the models the runtime starts on then. */
const CHANGED: Record<
  string,
  {
    readonly before?: (it: Awaited<ReturnType<typeof computer>>) => void;
    readonly change: (it: Awaited<ReturnType<typeof computer>>) => void;
    readonly runtime?: string;
    readonly models: Readonly<Record<string, string>>;
    readonly address?: string;
  }
> = {
  'its file names a login of no other company': {
    change: it => {
      it.setLogins({ glm: 'glm', own: 'glm', plain: 'none' });
      it.config.runtimes['my-own'] = { login: 'plain', profile: 'mine' };
    },
    models: {},
  },
  "its login became another company's": {
    change: it => it.setLogins({ glm: 'glm', own: 'other' }),
    models: OTHER,
    address: COMPANIES.other.address,
  },
  "its login was a sign-in and became a company's key": {
    before: it => it.setLogins({ glm: 'glm', own: 'none' }),
    change: it => it.setLogins({ glm: 'glm', own: 'other' }),
    models: OTHER,
    address: COMPANIES.other.address,
  },
  'its file names another profile, which names another model': {
    change: it => {
      it.config.runtimes['my-own'] = { login: 'own', profile: 'quick' };
    },
    models: { ...PUBLISHED, ANTHROPIC_MODEL: 'glm-5.3-flash' },
  },
  'its model set names another model': {
    change: it => {
      it.config['model-sets'].mine = { models: ['glm-5.3-flash'], default: 'glm-5.3-flash' };
    },
    models: { ...PUBLISHED, ANTHROPIC_MODEL: 'glm-5.3-flash' },
  },
  'its model set names a slot of the company': {
    before: it => {
      it.config['model-sets'].mine = { models: ['glm-5.3-flash'], default: 'glm-5.3-flash' };
    },
    change: it => {
      it.config['model-sets'].mine = { models: ['opus'], default: 'opus' };
    },
    models: PUBLISHED,
  },
  'its model set names a model only the release knows': {
    change: it => {
      it.config['model-sets'].mine = { models: ['glm-5.4'], default: 'glm-5.4' };
    },
    models: {
      ANTHROPIC_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
    },
  },
  'its settings name another model for a slot': {
    before: it => {
      it.settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'glm-5.3';
    },
    change: it => {
      it.settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'glm-5.3-flash';
    },
    models: { ...PUBLISHED, ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3-flash' },
  },
  'its settings name another model for a slot only the published catalog has': {
    change: it => {
      it.settings.env.CLAUDE_CODE_SUBAGENT_MODEL = 'glm-5.3';
    },
    models: { ...PUBLISHED, CLAUDE_CODE_SUBAGENT_MODEL: 'glm-5.3' },
  },
  'it is new': {
    change: it => {
      it.config.runtimes['my-second'] = { login: 'own', profile: 'quick' };
    },
    runtime: 'my-second',
    models: {
      ANTHROPIC_MODEL: 'glm-5.3-flash',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
    },
  },
};

test.each(Object.entries(CHANGED))(
  'a runtime changed while the daemon was stopped, and the one automatic resume after its start: it runs on the new row: %s',
  async (_what, { before, change, runtime = 'my-own', models, address = ADDRESS }) => {
    const it = await usedComputer(before);
    change(it);
    await it.restart();

    // Asked before anything the daemon does after its start.
    const resumed = it.resume(runtime);
    await it.begin();

    const { refused, env } = await resumed;
    expect(refused).toBeUndefined();
    expect(modelsOf(env)).toEqual(models);
    const row = (await it.rows()).find(published => published.displayName === runtime);
    if (Object.keys(models).length > 0) expect(row?.launchEnv?.ANTHROPIC_BASE_URL).toBe(address);
    // The runtime nobody changed keeps its good row.
    expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
  },
);

test('an automatic resume waits for the publish after start alone: no time passes, and the published catalog is not read', async () => {
  const it = await usedComputer();
  await it.restart();
  let over = false;
  const resumed = it.resume('my-own').finally(() => {
    over = true;
  });
  // Whole starts asked after it have ended: it is the publish it waits for, not a slow disk.
  for (let asked = 0; asked < 3; asked += 1) expect((await it.start('my-own')).refused).toBeUndefined();
  expect(over).toBe(false);

  await it.begin();

  expect((await resumed).env).toMatchObject(PUBLISHED);
});

test('the publish after start fails: an automatic resume goes on, on the rows that are there', async () => {
  const it = await usedComputer();
  await it.restart();
  it.publishing.ends = 'failed';

  const resumed = it.resume('my-own');
  await it.begin();

  expect((await resumed).env).toMatchObject(PUBLISHED);
});

test('the publish after start never ends: an automatic resume goes on 3 seconds after start, on the rows that are there', async () => {
  const it = await usedComputer();
  await it.restart();
  it.publishing.ends = 'never';
  let over = false;
  const resumed = it.resume('my-own').finally(() => {
    over = true;
  });

  await it.begin();
  await it.pass(2_999);
  for (let asked = 0; asked < 3; asked += 1) expect((await it.start('my-own')).refused).toBeUndefined();
  expect(over).toBe(false);
  await it.pass(1);

  expect((await resumed).env).toMatchObject(PUBLISHED);
});

const SECOND = {
  kind: 'runtime.put',
  name: 'my-second',
  credential: 'own',
  profile: 'mine',
  create: true,
  addAnother: true,
};

/** What a person does and waits for, each while `my-second` has no row yet: the last two find it in the owner's files. */
const ACTS = {
  // Its rows are the ones the person was shown before their Apply, made of what was known then.
  'a runtime they add': {
    act: async it => await it.apply(await it.propose(SECOND)),
    slots: ['glm-5.4', 'glm-5.4', 'glm-5.4'],
  },
  'a login they rename': {
    act: async it => {
      it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };
      await it.apply(await it.propose({ kind: 'credential.label', id: 'glm', label: 'Mine' }));
    },
    slots: ['glm-5.3', 'glm-5.3', 'glm-5.4'],
  },
  'a tool they install': {
    act: async it => {
      it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };
      await it.installTool();
    },
    slots: ['glm-5.3', 'glm-5.3', 'glm-5.4'],
  },
} satisfies Record<string, { act(it: Awaited<ReturnType<typeof computer>>): Promise<void>; slots: string[] }>;

test.each(Object.entries(ACTS))(
  'what a person does in the first moment is published when it answers, and the good rows are there after the end: %s',
  async (_what, { act, slots }) => {
    const it = await usedComputer();
    await it.restart();
    await it.begin();

    await act(it);
    expect(await it.slots()).toEqual(slots);
    expect((await it.start('my-second')).refused).toBeUndefined();

    await it.publishedRead();
    expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3', 'glm-5.3']);
    for (const runtime of ['glm', 'my-own', 'my-second'])
      expect((await it.start(runtime)).env).toMatchObject(PUBLISHED);
  },
);

test('a change seen in the first moment and applied after its end: the edited file is published right after it, with the good rows', async () => {
  const it = await usedComputer();
  await it.restart();
  await it.begin();
  const change = await it.propose(SECOND);

  await it.publishedRead();
  await it.apply(change);
  await it.quiet();

  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3', 'glm-5.3']);
});

test('the read ends after the 3 seconds: the built-in models are put right the moment it has', async () => {
  const it = await usedComputer();
  await it.restart();
  await it.begin();
  await it.pass(3_000);
  expect(await it.slots()).toEqual(['glm-5.4', 'glm-5.4']);

  await it.publishedRead();

  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
  expect((await it.start('my-own')).env).toMatchObject(PUBLISHED);
});

test('no network, or a read that hangs: what was edited while the daemon was stopped is published at once, and the last models stand 3 seconds', async () => {
  const it = await usedComputer();
  const triggers = async () => (await it.rows()).flatMap(row => (row.compactAt === undefined ? [] : [row.compactAt]));
  it.config.runtimes['my-own'] = { login: 'own', profile: 'mine', compactAt: 120_000 };
  await it.restart();

  await it.begin();
  await it.pass(2_999);
  expect(await triggers()).toEqual([120_000]);
  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  await it.pass(1);
  expect(await it.slots()).toEqual(['glm-5.4', 'glm-5.4']);

  // The read ends at last.
  await it.publishedRead();
  expect((await it.start('my-own')).env).toMatchObject(PUBLISHED);
});

test.each(['builtIn', 'none'] as const)(
  'a home with no manifest has no rows to lose: published in the first moment (catalogs: %s)',
  async catalogs => {
    const it = await computer();
    await it.restart(catalogs);

    await it.begin();
    expect(await it.rows()).toHaveLength(2);

    await it.publishedRead();
    expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  },
);

test('a damaged manifest does not wait: it is rebuilt in the first moment', async () => {
  const it = await usedComputer();
  await it.restart();
  await it.damage();

  await it.begin();

  expect(await it.rows()).toHaveLength(2);
  expect((await it.start('glm')).refused).toBeUndefined();
});

test('a release that does not know the model a login runs on does not take its runtime away', async () => {
  const it = await usedComputer();
  await it.restart('unaware');
  const offered = async () => ({
    rows: (await it.rows()).map(row => row.available),
    wrapperRefuses: (await it.wrapper('glm')).includes('no longer offered'),
  });

  await it.begin();
  expect(await offered()).toEqual({ rows: [true, true], wrapperRefuses: false });
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);

  await it.publishedRead();
  await it.pass(3_000);
  expect(await offered()).toEqual({ rows: [true, true], wrapperRefuses: false });
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
});

test('a model that left the model server on this computer is gone at once, also in the first moment', async () => {
  const it = await usedComputer(used => used.setLogins({ glm: 'glm', own: 'glm', here: 'local' }));
  const refusal = async () => ({
    row: (await it.rows()).find(row => row.displayName === 'here')?.available,
    wrapperRefuses: (await it.wrapper('here')).includes('here-1 is no longer offered'),
  });
  expect((await it.start('here')).env).toMatchObject({ ANTHROPIC_MODEL: 'here-1' });
  await it.restart();
  await it.begin();
  expect(await refusal()).toEqual({ row: true, wrapperRefuses: false });

  await it.installedNow('here-2');

  expect(await refusal()).toEqual({ row: false, wrapperRefuses: true });
});

test('a start beside a publish has one row whole, the old one or the new one', async () => {
  const it = await usedComputer();
  await it.restart();
  await it.begin();
  const old = (await it.start('my-own')).env;

  // Allowed on the old row, and the new one is published before it is launched.
  const across = await it.start('my-own', async () => await it.pass(3_000));
  const fresh = (await it.start('my-own')).env;
  expect(fresh).toMatchObject({ ANTHROPIC_MODEL: 'glm-5.4', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4' });
  expect(across.env).toEqual(old);

  // Starts all along a publish back to the published models.
  let over = false;
  const publish = it.publishedRead().finally(() => {
    over = true;
  });
  const seen: (typeof old)[] = [];
  while (!over) seen.push((await it.start('my-own')).env);
  await publish;
  for (const env of seen) expect([old, fresh]).toContainEqual(env);
  expect((await it.start('my-own')).env).toEqual(old);
});
