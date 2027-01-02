/**
 * A START RIGHT AFTER THE DAEMON STARTED AGAIN is handed the models its login has, not the ones built into the release
 * (measured 2026-12-23 on a GLM key: 3 of 6 restarts wrote `glm-5.4` over a row that serves `glm-5.3`, and it stayed).
 *
 * THE WORLD the boot-publish rows share: a computer with two GLM logins, the real daemon over a driven clock and the real
 * JobRunner, and the published catalog there when a row says so. The rows are in `boot-publish-first-moment`,
 * `boot-publish-changed-while-stopped` and `boot-publish-resume` (one file was over the 30 s a test file may take).
 */
import { afterEach, expect } from 'bun:test';
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LaunchPart, LaunchPartSource, RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { HookDecision } from '@ferretry/kernel/contract';
import { LoginPaused } from '@ferretry/plugin-usage/contract';
import { fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import {
  LoginChanged,
  type LoginView,
  ModelCatalogSourcesSchema,
  ModelsChanged,
} from '@ferretry/plugin-logins/contract';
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

const hosts: TestHost[] = [];

export const ADDRESS = 'https://glm.example.test/anthropic';

/** What a login of this company has, as the published catalog says. */
export const PUBLISHED = {
  ANTHROPIC_MODEL: 'glm-5.3',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
  // The catalogs built into the release pin no such slot.
  CLAUDE_CODE_SUBAGENT_MODEL: 'glm-5.3-flash',
};

/** The models another company's login has, whatever the release or the published catalog says of the first one. */
export const OTHER = {
  ANTHROPIC_MODEL: 'other-1',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'other-1',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'other-1',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'other-1',
};

/** The model variables of a launch, and nothing else of it. */
export const modelsOf = (env: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(env ?? {}).filter(([name]) => name in PUBLISHED));

export const COMPANIES = {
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
export async function computer() {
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
  const publishing = { ends: 'well' as 'well' | 'failed' | 'never', fromFiles: 0 };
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
          if (property === 'publishFromFiles') publishing.fromFiles += 1;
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
    /** What Logins shows of a login is another now, and it says so with `status`, as it does for a number and for a sign-in alike. */
    loginSays: async (id: string, shown: Partial<LoginView>): Promise<void> => {
      const { logins: rows } = await logins.list();
      logins.setLogins(rows.map(row => (row.id === id ? { ...row, ...shown } : row)));
      host.emit(LoginChanged, { loginId: id as never, change: 'status' });
      await quiet();
    },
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
    /** A launcher script as an older version wrote it. */
    writeWrapper: async (name: string, text: string) => await writeFile(join(world.fleet, 'bin', name), text),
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
export async function usedComputer(before: (it: Awaited<ReturnType<typeof computer>>) => void = () => {}) {
  const it = await computer();
  before(it);
  await it.publishedRead();
  await it.begin();
  await it.pass(3_000);
  return it;
}

/** Registers, for the file that calls it, the clean-up every row needs: its hosts and its worlds end with it. */
export function endWorldsAfterEach(): void {
  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop();
    await cleanupWorlds();
  });
}
