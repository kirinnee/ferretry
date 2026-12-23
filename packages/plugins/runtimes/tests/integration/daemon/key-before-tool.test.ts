/**
 * A KEY SAVED BEFORE ITS TOOL IS THERE (found by walking the first setup on an empty computer, 2026-12-22): the fleet is
 * published the moment the key is saved, with nothing in it, because Claude Code is not installed yet. Seventeen seconds later it
 * is, its runtime can start, and no file moved, so nothing published it. The first ferret was then handed no model and Claude Code
 * asked DeepSeek and OpenRouter for Claude Opus.
 *
 * Both ways of setup, Express and Advanced, are this same order at the daemon, through the one install route there is: the login,
 * the install, the start.
 */
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LaunchPart, LaunchPartSource, RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { HookDecision } from '@ferretry/kernel/contract';
import { fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import {
  type EnvironmentLoginTemplate,
  LoginChanged,
  ModelCatalogSourcesSchema,
} from '@ferretry/plugin-logins/contract';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { FIRST_MOMENT_JOB } from '../../../daemon/host-assembly.ts';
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

/** The real Claude Code offers an auto check, so an auto start asks for the published row before anything else. */
class CheckedFerrets extends FakeFerrets {
  override harnessFacts(key: string) {
    const facts = super.harnessFacts(key);
    return facts === undefined ? undefined : { ...facts, checksAutoLaunch: true as const };
  }
}

const CLAUDE = '/fixture/bin/claude';
const NPM = '/fixture/bin/npm';
const ADDRESS = {
  deepseek: 'https://api.deepseek.com/anthropic',
  openrouter: 'https://openrouter.ai/api',
} as const;
type Company = keyof typeof ADDRESS;

/** A key as Logins shows it: its preset and the names of its variables. */
const key = (company: Company, harnesses: ('claude-code' | 'codex')[]) =>
  sampleLogin(company, {
    store: 'environment',
    harness: harnesses[0],
    harnesses,
    environment: {
      preset: { id: company, label: company, docs: 'https://example.test' },
      variables: [{ name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: ADDRESS[company] }],
      quotaSource: 'none',
      missingSecrets: [],
      test: { available: false, reason: 'not here' },
    },
  } as never);

/** An empty computer: no tool, no login, no file. `gate` is what a start is really asked, taken from the daemon itself. */
async function emptyComputer() {
  const logins = fakeLogins([]);
  logins.setModelSources(
    ModelCatalogSourcesSchema.parse({
      catalogs: builtInModelCatalogs(),
      presets: Object.keys(ADDRESS).map(id => ({
        id,
        catalog: id,
        variables: { claude: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'] },
      })),
    }),
  );
  const world = await fleetWorld();
  const clock = fixedClock();
  const executables: string[] = [NPM];
  const templates: EnvironmentLoginTemplate[] = [];
  const seen: { publishes: number; broken?: Error } = { publishes: 0 };
  let hooks: Record<string, unknown> | undefined;
  const daemon = runtimesDaemon(ctx => {
    const assembly = hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never);
    const catalog = new Proxy(assembly.catalog, {
      get(target, property) {
        if (property === 'publishFromFiles' || property === 'publishMissing')
          return async () => {
            seen.publishes += 1;
            if (seen.broken !== undefined) throw seen.broken;
            return await target[property]?.();
          };
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return { ...assembly, catalog };
  });
  const host = await testHost({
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
      ferrets: new CheckedFerrets(),
      logins,
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: new StandInAdmission(() => ownerStanding()),
    clock,
    config: {},
    ownerHome: world.person,
    executables,
    searchPath: '/fixture/bin',
    spawn: () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }) as never,
    // The package manager: when it has run, the tool is there.
    start: () => {
      executables.push(CLAUDE);
      const nothing = () => new Response('').body;
      return { pid: 1, exited: Promise.resolve(0), stdout: nothing(), stderr: nothing(), kill: () => true } as never;
    },
  });
  hosts.push(host);
  // Whoever sets a computer up does it long after its daemon started: the first moment is over (`first-moment.ts`).
  await host.runJob(FIRST_MOMENT_JOB);
  await clock.advance(60_000);
  if (hooks === undefined) throw new Error('the daemon was not built');
  const taken = hooks;
  const published = async () =>
    (JSON.parse(await readFile(join(world.fleet, 'manifest.json'), 'utf8')) as FleetManifest).runtimes.map(
      row => row.name as string,
    );
  /** What a publish nobody waits for leaves behind. */
  const soon = async (done: () => Promise<boolean>): Promise<void> => {
    const end = Date.now() + 20_000;
    while (!(await done().catch(() => false))) {
      if (Date.now() > end) throw new Error('timed out waiting for a publish');
      await Bun.sleep(20);
    }
  };
  return {
    logins,
    manifest: async () => await readFile(join(world.fleet, 'manifest.json'), 'utf8'),
    soon,
    clock,
    executables,
    seen,
    published,
    /** The key is saved, and Logins says so: what publishes the fleet. */
    saveKey: async (company: Company, harnesses: ('claude-code' | 'codex')[] = ['claude-code'], beside = false) => {
      const kept = beside ? (await logins.list()).logins : [];
      logins.setLogins([...kept, key(company, harnesses)]);
      templates.push({
        kind: 'templates',
        id: company,
        harness: 'claude-code',
        preset: company,
        ...(harnesses.includes('codex')
          ? {
              claude: { env: { ANTHROPIC_BASE_URL: ADDRESS[company], ANTHROPIC_AUTH_TOKEN: '${secret:THE_KEY}' } },
              codex: {
                env: { THE_KEY: '${secret:THE_KEY}' },
                codexProvider: {
                  id: company,
                  name: company,
                  baseUrl: 'https://api.example.test/',
                  keyVariable: 'THE_KEY',
                  model: 'deepseek-flash',
                },
              },
            }
          : { env: { ANTHROPIC_BASE_URL: ADDRESS[company], ANTHROPIC_AUTH_TOKEN: '${secret:THE_KEY}' } }),
      });
      logins.setTemplates(templates);
      const before = seen.publishes;
      host.emit(LoginChanged, { loginId: company as never, change: 'added' });
      await host.settle();
      await soon(async () => seen.publishes > before && Array.isArray(await published()));
      await host.settle();
    },
    checkAgain: async () => {
      expect((await host.request('GET', '/v1/runtimes/setup/scan', { query: { fresh: '1' } })).status).toBe(200);
    },
    install: async () =>
      (
        await host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['claude-code'] } })
      ).json<{
        outcomes: { harness: string; outcome: string }[];
      }>().outcomes,
    /** Every publish and event so far has ended. */
    settled: async () => {
      await host.settle();
      await Bun.sleep(300);
    },
    /** The start's one question to the gate, with nothing asked before it. */
    decide: async (runtime: string, login: string) =>
      await (taken['start.decide'] as (input: unknown) => Promise<HookDecision>)({
        ferret: 'f2',
        harness: 'claude-code',
        runtime,
        login,
        name: 'a',
        role: 'lead',
        folder: '/work/a',
        by: 'owner',
      }),
    /** One start, in the order Ferrets asks: which runtime, may it start, what is it launched with. */
    start: async (company: Company, mode: 'auto' | 'interactive' = 'interactive') => {
      const answer = await (taken['runtime.start:runtimes'] as RuntimeStartSource).resolve(company, undefined, mode);
      if (!answer.ok) return { refused: answer.sentence };
      const ask = { ferret: 'f1', harness: answer.harness, runtime: company, login: answer.login };
      const decision = await (taken['start.decide'] as (input: unknown) => Promise<HookDecision>)({
        ...ask,
        name: 'a',
        role: 'lead',
        folder: '/work/a',
        by: 'owner',
      });
      if (!decision.allow) return { refused: decision.reason };
      const source = (taken['launch.parts'] as () => { item: LaunchPartSource }[])()[0];
      if (source === undefined) throw new Error('no launch source');
      const parts: readonly LaunchPart[] = await source.item.parts(ask as never);
      return { env: Object.assign({}, ...parts.flatMap(part => (part.kind === 'env' ? [part.env] : []))) };
    },
  };
}

for (const [company, model] of [
  ['deepseek', /^deepseek-/u],
  ['openrouter', /sonnet/u],
] as const) {
  test(`${company}: the key first, Claude Code installed 17 seconds later, and the first ferret asks for the key's own model`, async () => {
    const computer = await emptyComputer();
    await computer.saveKey(company);
    expect(await computer.published()).toEqual([]);

    await computer.clock.advance(17_000);
    expect(await computer.install()).toMatchObject([{ harness: 'claude-code', outcome: 'installed' }]);
    expect(await computer.published()).toEqual([company]);

    const publishes = computer.seen.publishes;
    const first = await computer.start(company);
    expect(first.refused).toBeUndefined();
    expect(first.env.ANTHROPIC_MODEL).toMatch(model);
    expect(await computer.start(company, 'auto')).toEqual(first);
    // Published, so neither start asked for a publish.
    expect(computer.seen.publishes).toBe(publishes);
  });
}

for (const mode of ['interactive', 'auto'] as const) {
  test(`installed by hand in a terminal: the first ${mode} start is refused, never sent out without a model, and the next one works`, async () => {
    const computer = await emptyComputer();
    await computer.saveKey('deepseek');
    await computer.clock.advance(17_000);
    computer.executables.push(CLAUDE);

    expect((await computer.start('deepseek', mode)).refused).toContain('runtime deepseek was not started');
    await computer.soon(async () => (await computer.published()).includes('deepseek'));

    expect((await computer.start('deepseek', mode)).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
  });
}

test('installed by hand, then "Check again" on the setup page: the first start already works', async () => {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  await computer.clock.advance(17_000);
  computer.executables.push(CLAUDE);

  await computer.checkAgain();
  await computer.soon(async () => (await computer.published()).includes('deepseek'));

  expect((await computer.start('deepseek')).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});

test('with every runtime published, neither an install nor "Check again" writes a row again, whatever Logins answers', async () => {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  await computer.clock.advance(17_000);
  await computer.install();
  const good = await computer.manifest();
  // What makes a row worse: Logins has no catalogs to give just now, or other ones.
  const answers = [
    async () => {
      throw new Error('Logins is busy');
    },
    async () => ModelCatalogSourcesSchema.parse({ catalogs: { zai: builtInModelCatalogs().zai }, presets: [] }),
  ];

  for (const modelSources of answers) {
    Object.assign(computer.logins, { modelSources });
    const before = computer.seen.publishes;
    await computer.install();
    await computer.checkAgain();
    await computer.soon(async () => computer.seen.publishes >= before + 2);
    await computer.settled();
    expect(await computer.manifest()).toBe(good);
  }
  expect((await computer.start('deepseek')).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});

test('a catalog that cannot be read publishes no row without its models: the start is refused until it can', async () => {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  await computer.clock.advance(17_000);
  const read = computer.logins.modelSources;
  Object.assign(computer.logins, {
    modelSources: async () => {
      throw new Error('Logins is busy');
    },
  });

  await computer.install();
  expect(await computer.published()).toEqual([]);
  expect((await computer.start('deepseek')).refused).toContain('was not started');

  Object.assign(computer.logins, { modelSources: read });
  await computer.settled();
  await computer.start('deepseek');
  await computer.soon(async () => (await computer.published()).includes('deepseek'));
  expect((await computer.start('deepseek')).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});

test('a second key while Logins gives half its catalogs: the first key keeps its models, the second waits', async () => {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  await computer.clock.advance(17_000);
  await computer.install();
  const good = await computer.manifest();
  // The second key's own publish is lost, so only the publish for what is missing is left to run.
  computer.seen.broken = new Error('the disk is full');
  await computer.saveKey('openrouter', ['claude-code'], true);
  await computer.settled();
  computer.seen.broken = undefined;
  const read = computer.logins.modelSources;
  const { openrouter } = builtInModelCatalogs();
  Object.assign(computer.logins, {
    modelSources: async () =>
      ModelCatalogSourcesSchema.parse({
        catalogs: { openrouter },
        presets: [{ id: 'openrouter', catalog: 'openrouter', variables: {} }],
      }),
  });

  await computer.install();
  expect(await computer.manifest()).toBe(good);
  expect((await computer.start('openrouter')).refused).toContain('was not started');
  expect((await computer.start('deepseek')).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);

  Object.assign(computer.logins, { modelSources: read });
  await computer.install();
  expect((await computer.start('openrouter')).env.ANTHROPIC_MODEL).toMatch(/sonnet/u);
  expect((await computer.start('deepseek')).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});

test('a key that ran in Codex until Claude Code came: its row follows, and Claude Code gets the key’s own model', async () => {
  const computer = await emptyComputer();
  computer.executables.push('/fixture/bin/codex');
  await computer.saveKey('deepseek', ['claude-code', 'codex']);
  await computer.settled();
  expect(await computer.published()).toEqual(['deepseek']);
  await computer.clock.advance(17_000);

  await computer.install();
  const first = await computer.start('deepseek');

  expect(first.refused).toBeUndefined();
  expect(first.env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});

test('any other login with nothing published starts as before, whatever Logins cannot read just now', async () => {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  computer.executables.push(CLAUDE);
  await computer.clock.advance(17_000);
  const token = sampleLogin('year', {
    store: 'environment',
    provider: 'anthropic',
    environment: {
      variables: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', kind: 'secret', secrets: ['T'], set: true }],
      quotaSource: 'none',
      missingSecrets: [],
      test: { available: false, reason: 'not here' },
    },
  } as never);
  computer.logins.setLogins([sampleLogin('claude-you', { store: 'host' }), token, key('deepseek', ['claude-code'])]);
  const broken = async () => {
    throw new Error('a file is broken');
  };
  Object.assign(computer.logins, { environmentTemplates: broken, modelSources: broken });

  expect(await computer.decide('claude-you', 'claude-you')).toEqual({ allow: true });
  expect(await computer.decide('year', 'year')).toEqual({ allow: true });
  // The key of another company does not: nobody can say which model it should ask for.
  expect((await computer.decide('deepseek', 'deepseek')).allow).toBe(false);
});

test('a publish that fails after the install refuses the start until one succeeds', async () => {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  await computer.clock.advance(17_000);
  computer.seen.broken = new Error('the disk is full');

  expect(await computer.install()).toMatchObject([{ outcome: 'installed' }]);
  expect((await computer.start('deepseek')).refused).toContain('its models are not ready yet');
  await computer.soon(async () => computer.seen.publishes >= 3);
  expect((await computer.start('deepseek')).refused).toContain('its models are not ready yet');

  computer.seen.broken = undefined;
  await computer.start('deepseek');
  await computer.soon(async () => (await computer.published()).includes('deepseek'));
  expect((await computer.start('deepseek')).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});
