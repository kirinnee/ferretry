/**
 * A START RIGHT AFTER THE DAEMON STARTED AGAIN is handed the models its login has, not the ones built into the release
 * (measured 2026-12-23 on a GLM key: 3 of 6 restarts wrote `glm-5.4` over a row that serves `glm-5.3`, and it stayed).
 *
 * Logins answers the built-in model catalogs until it has read the published one, and then says `logins.models-changed`. The
 * publish the daemon does after start ran beside that read, so whichever was first decided the rows. Now the last rows stand
 * until the read has ended, 3 seconds at the most (`first-moment.ts`). The order is held here: the published catalog is there
 * when the test says so, and the jobs run on the real JobRunner over a driven clock.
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
};

const sourcesWith = (zai: unknown) =>
  ModelCatalogSourcesSchema.parse({
    catalogs: { zai },
    presets: [
      {
        id: 'zai-glm',
        catalog: 'zai',
        variables: { claude: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'API_TIMEOUT_MS'] },
      },
    ],
  });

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
        models: [
          { ...best, id: 'glm-5.4', label: 'GLM-5.4' },
          ...older.map(({ default: _default, ...model }) => model),
        ],
      },
    });
  return {
    published: sourcesWith({ ...zai, origin: 'published' }),
    builtIn: release(claude.models),
    /** A release that does not know the model the logins run on. */
    unaware: release(claude.models.filter(model => model !== best)),
    /** Logins could not say. */
    none: ModelCatalogSourcesSchema.parse({ catalogs: {}, presets: [] }),
  };
}

const key = (id: string) =>
  sampleLogin(id, {
    store: 'environment',
    environment: {
      preset: { id: 'zai-glm', label: 'GLM', docs: 'https://example.test' },
      variables: [{ name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: ADDRESS }],
      quotaSource: 'none',
      missingSecrets: [],
      test: { available: false, reason: 'not here' },
    },
  } as never);

/** A computer with two GLM logins: `glm` has the runtime Ferretry makes, `own` one of the owner's with a profile of theirs. */
async function computer() {
  const known = catalogs();
  // Read live, so an edit made while the daemon is stopped is what it finds at its next start.
  const config = {
    runtimes: { 'my-own': { login: 'own', profile: 'mine' } } as Record<string, unknown>,
    profiles: { mine: { contents: ['modelSets/mine'] } },
    // Names no model of the company's, so the runtime runs the catalog's default.
    'model-sets': { mine: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
  };
  const world = await fleetWorld();
  const manifestPath = join(world.fleet, 'manifest.json');
  const clock = fixedClock();
  const logins = fakeLogins([key('glm'), key('own')]);
  logins.setTemplates(
    ['glm', 'own'].map(id => ({
      kind: 'templates' as const,
      id,
      harness: 'claude-code' as const,
      preset: 'zai-glm',
      env: { ANTHROPIC_BASE_URL: ADDRESS, ANTHROPIC_AUTH_TOKEN: '${secret:THE_KEY}' },
    })),
  );
  const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };
  /** Every job run and publish that began, so a test goes on only once all of them have ended. */
  const begun = new Set<Promise<unknown>>();
  const track = <T>(run: Promise<T>): Promise<T> => {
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
        return (...asked: unknown[]) => track(Promise.resolve(value.apply(target, asked)));
      },
    });
    return { ...assembly, catalog };
  });
  let host = await testHost({
    plugins: [
      ...settingsOwners(),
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
  return {
    config,
    begin,
    pass,
    manifest,
    rows,
    /** Logins has read the published catalog and says so, and all that sets off ends. */
    publishedRead: async (): Promise<void> => {
      logins.setModelSources(known.published);
      host.emit(ModelsChanged, {});
      await quiet();
    },
    /** A login of no other company: Claude Code picks the models by itself. */
    addPlainLogin: () => {
      logins.setLogins([key('glm'), key('own'), sampleLogin('plain')]);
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
      logins.setModelSources(known[release]);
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
    /**
     * One start, in the order Ferrets asks: which runtime, may it start, what is it launched with. `between` runs after the
     * start was allowed.
     */
    start: async (runtime: string, between: () => Promise<void> = async () => {}) => {
      const answer = await (hooks['runtime.start:runtimes'] as RuntimeStartSource).resolve(
        runtime,
        undefined,
        'interactive',
      );
      if (!answer.ok) return { refused: answer.sentence };
      const ask = { ferret: 'f1', harness: answer.harness, runtime, login: answer.login };
      const decision = await (hooks['start.decide'] as (input: unknown) => Promise<HookDecision>)({
        ...ask,
        name: 'a',
        role: 'lead',
        folder: '/work/a',
        by: 'owner',
      });
      if (!decision.allow) return { refused: decision.reason };
      await between();
      const source = (hooks['launch.parts'] as () => { item: LaunchPartSource }[])()[0];
      if (source === undefined) throw new Error('no launch source');
      const parts: readonly LaunchPart[] = await source.item.parts(ask as never);
      return { env: Object.assign({}, ...parts.flatMap(part => (part.kind === 'env' ? [part.env] : []))) };
    },
  };
}

/** The home as the last run of the daemon left it: its rows made from the published catalog. */
async function usedComputer() {
  const it = await computer();
  await it.publishedRead();
  await it.begin();
  await it.pass(3_000);
  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  return it;
}

test('started again, and a ferret at once: it asks for the models its login has', async () => {
  const it = await usedComputer();
  const rows = await it.manifest();
  await it.restart();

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
  'in the first moment nothing is published over the last rows: %s',
  async (who, ask) => {
    const it = await usedComputer();
    const files = await it.files();
    const second = ['"Check again"', 'the launch gate'].includes(who);
    await it.restart();
    await it.begin();
    if (second) it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };

    await ask(it);
    await it.quiet();

    expect(await it.files()).toEqual(files);
    expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
    // Its end does what was asked.
    await it.publishedRead();
    expect(await it.slots()).toEqual(second ? ['glm-5.3', 'glm-5.3', 'glm-5.3'] : ['glm-5.3', 'glm-5.3']);
  },
);

test('a runtime with no row yet waits for the end of the first moment, and the rows that are there stay good', async () => {
  const it = await usedComputer();
  const files = await it.files();
  it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };
  await it.restart();

  await it.begin();

  expect(await it.files()).toEqual(files);
  expect((await it.start('my-second')).refused).toContain('my-second was not started');
  await it.publishedRead();
  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3', 'glm-5.3']);
  expect((await it.start('my-second')).env).toMatchObject(PUBLISHED);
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
  'a runtime they add': async it => await it.apply(await it.propose(SECOND)),
  'a login they rename': async it => {
    it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };
    await it.apply(await it.propose({ kind: 'credential.label', id: 'glm', label: 'Mine' }));
  },
  'a tool they install': async it => {
    it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };
    await it.installTool();
  },
} satisfies Record<string, (it: Awaited<ReturnType<typeof computer>>) => Promise<void>>;

test.each(Object.entries(ACTS))(
  'what a person does in the first moment is published when it answers, and the good rows are there after the end: %s',
  async (_what, act) => {
    const it = await usedComputer();
    await it.restart();
    await it.begin();

    await act(it);
    // Their act does not wait: its rows are made of what is known now.
    expect(await it.slots()).toEqual(['glm-5.4', 'glm-5.4', 'glm-5.4']);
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

test('a runtime moved to another login while the daemon was stopped does not start on the row of the old one', async () => {
  const it = await usedComputer();
  it.addPlainLogin();
  it.config.runtimes['my-own'] = { login: 'plain', profile: 'mine' };
  await it.restart();
  await it.begin();

  expect((await it.start('my-own')).refused).toContain('my-own was not started: its models are not ready yet');
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);

  await it.publishedRead();
  expect((await it.start('my-own')).env).not.toHaveProperty('ANTHROPIC_MODEL');
  // And back, from a login that names no model of its own.
  it.config.runtimes['my-own'] = { login: 'own', profile: 'mine' };
  await it.restart();
  await it.begin();
  expect((await it.start('my-own')).refused).toContain('my-own was not started: its models are not ready yet');
  await it.publishedRead();
  expect((await it.start('my-own')).env).toMatchObject(PUBLISHED);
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

test('no network, or a read that hangs: what was edited while the daemon was stopped is published 3 seconds after start', async () => {
  const it = await usedComputer();
  const triggers = async () => (await it.rows()).flatMap(row => (row.compactAt === undefined ? [] : [row.compactAt]));
  it.config.runtimes['my-own'] = { login: 'own', profile: 'mine', compactAt: 120_000 };
  await it.restart();

  await it.begin();
  await it.pass(2_999);
  expect(await triggers()).toEqual([]);
  await it.pass(1);

  expect(await triggers()).toEqual([120_000]);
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
  const seen: unknown[] = [];
  while (!over) seen.push((await it.start('my-own')).env);
  await publish;
  for (const env of seen) expect([old, fresh]).toContainEqual(env);
  expect((await it.start('my-own')).env).toEqual(old);
});
