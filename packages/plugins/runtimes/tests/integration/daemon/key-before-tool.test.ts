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
import { readFile, writeFile } from 'node:fs/promises';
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
import { ProfileClaudeSettingsSource, ProfileCodexSettingsSource } from '../../../contract/index.ts';
import { MANIFEST_REPAIR_JOB } from '../../../daemon/host-assembly.ts';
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
const CODEX = '/fixture/bin/codex';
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

/** What a restart leaves as it is: the files, the logins, and the tools that are there. */
interface Kept {
  readonly world: Awaited<ReturnType<typeof fleetWorld>>;
  readonly logins: ReturnType<typeof fakeLogins>;
  readonly templates: EnvironmentLoginTemplate[];
  readonly executables: string[];
  /** `held`: a look for a tool on the `PATH` while the plugin has not started waits for it before it answers. */
  readonly own: { path?: string; started: boolean; broken?: Error; codexBroken?: Error; held?: Promise<void> };
  /** The configuration files a person made. */
  readonly config: Record<string, unknown>;
}

/** An empty computer: no tool, no login, no file (or, after a restart, what `kept` holds), with the real daemon half over it. */
async function emptyComputer(kept?: Kept, config: Kept['config'] = kept?.config ?? {}) {
  const logins = kept?.logins ?? fakeLogins([]);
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
  const world = kept?.world ?? (await fleetWorld());
  const clock = fixedClock();
  const executables: string[] = kept?.executables ?? [NPM];
  const templates: EnvironmentLoginTemplate[] = kept?.templates ?? [];
  /** `held`: a publish waits for it before it begins. */
  const seen: { publishes: number; broken?: Error; held?: Promise<void> } = { publishes: 0 };
  /** Ferretry's own copy of Claude Code, which Claude Code's plugin knows of, and whether that plugin has started. */
  const own: Kept['own'] = kept?.own ?? { started: true };
  let hooks: Record<string, unknown> | undefined;
  const daemon = runtimesDaemon(ctx => {
    const provider = (hook: never, key: never): unknown => {
      const given = ctx.hooks.provider(hook, key) as 'unavailable' | { readonly kit?: object };
      if (hook === ProfileCodexSettingsSource && given !== 'unavailable' && own.codexBroken !== undefined)
        return {
          ...given,
          kit: { ...given.kit, installer: { installed: async () => await Promise.reject(own.codexBroken) } },
        };
      if (hook !== ProfileClaudeSettingsSource || given === 'unavailable') return given;
      if (!own.started) return 'unavailable';
      return {
        ...given,
        kit: {
          ...given.kit,
          installer: {
            installed: async () => {
              if (own.broken !== undefined) throw own.broken;
              return own.path;
            },
          },
        },
      };
    };
    const assembly = hostAssembly({
      ...ctx,
      hooks: { ...ctx.hooks, provider },
      kernel: {
        ...ctx.kernel,
        roots: world.roots,
        paths: {
          ...ctx.kernel.paths,
          which: async (...asked: Parameters<typeof ctx.kernel.paths.which>) => {
            const held = own.started ? undefined : own.held;
            const found = await ctx.kernel.paths.which(...asked);
            await held;
            return found;
          },
        },
      },
    } as never);
    const catalog = new Proxy(assembly.catalog, {
      get(target, property) {
        if (property === 'publishFromFiles' || property === 'publishMissing')
          return async () => {
            seen.publishes += 1;
            await seen.held;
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
    config,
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
    /** The daemon ends, and a new one starts over the same files: it knows nothing of what the old one had found. */
    restart: async () => {
      await host.stop();
      hosts.splice(hosts.indexOf(host), 1);
      return await emptyComputer({ world, logins, templates, executables, own, config });
    },
    /** The login `id` is now a key of another company, under the same name. */
    moveTo: async (id: Company, company: Company) => {
      const { logins: before } = await logins.list();
      logins.setLogins(
        before.map(login => ((login.id as string) === id ? { ...key(company, ['claude-code']), id: login.id } : login)),
      );
      templates.splice(
        templates.findIndex(template => template.id === id),
        1,
        {
          kind: 'templates',
          id,
          harness: 'claude-code',
          preset: company,
          env: { ANTHROPIC_BASE_URL: ADDRESS[company], ANTHROPIC_AUTH_TOKEN: '${secret:THE_KEY}' },
        },
      );
      logins.setTemplates(templates);
    },
    logins,
    manifest: async () => await readFile(join(world.fleet, 'manifest.json'), 'utf8'),
    /** What Ferretry keeps of each runtime by its name: its id, and the folder that goes with it once it is published. */
    ids: async () =>
      (
        JSON.parse(await readFile(join(world.fleet, 'ids.json'), 'utf8')) as {
          runtimes: Record<string, { id: string }>;
        }
      ).runtimes,
    homes: async () =>
      (JSON.parse(await readFile(join(world.fleet, 'manifest.json'), 'utf8')) as FleetManifest).accounts.map(
        row => row.home,
      ),
    /** The tool of each runtime in the list. */
    tools: async () =>
      Object.fromEntries(
        (JSON.parse(await readFile(join(world.fleet, 'manifest.json'), 'utf8')) as FleetManifest).runtimes.map(row => [
          row.name,
          row.harness as string,
        ]),
      ),
    /** What the runtime's own command in a terminal is. */
    wrapper: async (name: string) => await readFile(join(world.fleet, 'bin', name), 'utf8'),
    available: async () =>
      (JSON.parse(await readFile(join(world.fleet, 'manifest.json'), 'utf8')) as FleetManifest).accounts.map(
        row => row.available,
      ),
    /** What a restart of an older version left: no runtime in the list, and none with an id. */
    loseList: async () => {
      const at = join(world.fleet, 'manifest.json');
      const manifest = JSON.parse(await readFile(at, 'utf8')) as FleetManifest;
      await writeFile(at, JSON.stringify({ ...manifest, accounts: [], runtimes: [] }));
      await writeFile(join(world.fleet, 'ids.json'), JSON.stringify({ version: 1, runtimes: {} }));
    },
    /** Something published the fleet from its files. */
    publishNow: async () => {
      const before = seen.publishes;
      host.emit(LoginChanged, { loginId: 'deepseek' as never, change: 'edited' });
      await host.settle();
      await soon(async () => seen.publishes > before);
      await Bun.sleep(300);
    },
    damage: async () => await writeFile(join(world.fleet, 'manifest.json'), '{"runtimes": ['),
    /** What the log says of auto starts whose row could not answer at once. */
    checks: () => host.logs.filter(line => line.message.startsWith('an auto start of')).map(line => line.message),
    soon,
    clock,
    executables,
    own,
    /** The list of runtimes, as any other plugin or a page asks for it. */
    list: async () => expect((await host.request('GET', '/v1/runtimes')).status).toBe(200),
    /** The publish the daemon does after its start. */
    afterStart: async () => await host.runJob(MANIFEST_REPAIR_JOB),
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

/** A key, and Claude Code installed by hand in a terminal later: its runtime can start, and has no published row. */
async function installedByHand() {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  await computer.clock.advance(17_000);
  computer.executables.push(CLAUDE);
  return computer;
}

/** Whether it has ended by now. The clock stands still, so no wait of the daemon's ends meanwhile. */
const ended = async (run: Promise<unknown>): Promise<boolean> =>
  await Promise.race([run.then(() => true), Bun.sleep(300).then(() => false)]);

const NOT_CHECKED = 'runtime deepseek was not started: its auto launch could not be checked;';

test('installed by hand in a terminal: the first interactive start is refused, never sent out without a model, and the next one works', async () => {
  const computer = await installedByHand();

  expect((await computer.start('deepseek')).refused).toContain('runtime deepseek was not started');
  await computer.soon(async () => (await computer.published()).includes('deepseek'));

  expect((await computer.start('deepseek')).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
  expect(computer.checks()).toEqual([]);
});

test('installed by hand in a terminal: the first auto start waits for its row and goes, with the key’s own model', async () => {
  const computer = await installedByHand();

  expect((await computer.start('deepseek', 'auto')).env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
  expect(computer.checks()).toEqual([
    'an auto start of runtime deepseek could not be checked at once (it had no published row yet): it could a moment later',
  ]);
});

/** A key and Ferretry's own copy of Claude Code, its runtime published. `beside`: a second key, for a Codex on the `PATH`. */
async function setUp(beside = false) {
  const computer = await emptyComputer();
  if (beside) {
    computer.executables.push(CODEX);
    await computer.saveKey('openrouter', ['codex']);
  }
  await computer.saveKey('deepseek', ['claude-code'], beside);
  computer.own.path = '/fixture/own/claude';
  await computer.checkAgain();
  await computer.soon(async () => (await computer.published()).includes('deepseek'));
  await computer.settled();
  const kept = { ids: await computer.ids(), homes: await computer.homes() };
  expect(Object.keys(kept.ids).toSorted()).toEqual(beside ? ['deepseek', 'openrouter'] : ['deepseek']);
  return { computer, kept };
}

/** A new daemon that is asked for its runtimes before Claude Code's plugin has started, and then does its publish after the start. */
async function restarted(computer: Awaited<ReturnType<typeof emptyComputer>>) {
  computer.own.started = false;
  const next = await computer.restart();
  await next.list();
  computer.own.started = true;
  await next.afterStart();
  return next;
}

test('five restarts, the runtimes asked for each time before Claude Code’s plugin has started: nothing is written, and the first start goes at once', async () => {
  let { computer, kept } = await setUp();
  const good = await computer.manifest();

  for (const mode of ['interactive', 'auto', 'interactive', 'auto', 'auto'] as const) {
    computer = await restarted(computer);
    expect(await computer.manifest()).toBe(good);
    expect({ ids: await computer.ids(), homes: await computer.homes() }).toEqual(kept);
    const publishes = computer.seen.publishes;
    expect((await computer.start('deepseek', mode)).env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
    expect(computer.seen.publishes).toBe(publishes);
    expect(computer.checks()).toEqual([]);
  }

  // Really gone, it takes its runtime out, as before.
  delete computer.own.path;
  computer = await restarted(computer);
  expect(await computer.published()).toEqual([]);
});

for (const [what, fail] of [
  [
    'of the same tool',
    (computer: Awaited<ReturnType<typeof emptyComputer>>) => (computer.own.broken = new Error('not read')),
  ],
  [
    'of another tool',
    (computer: Awaited<ReturnType<typeof emptyComputer>>) => {
      computer.executables.splice(computer.executables.indexOf(CODEX), 1);
      computer.own.codexBroken = new Error('not read');
    },
  ],
] as const) {
  test(`a login moved to another company while the daemon was off, and the search ${what} fails: every runtime stays, and the ferret asks for the new company’s model`, async () => {
    const { computer, kept } = await setUp(true);
    await computer.moveTo('deepseek', 'openrouter');
    fail(computer);

    const next = await restarted(computer);

    expect((await next.published()).toSorted()).toEqual(['deepseek', 'openrouter']);
    expect(await next.ids()).toEqual(kept.ids);
    expect(await next.manifest()).not.toContain('"deepseek-');
    for (const mode of ['interactive', 'auto'] as const)
      expect((await next.start('deepseek', mode)).env?.ANTHROPIC_MODEL).toMatch(/sonnet/u);

    // It answers again: at the next look at the runtimes the daemon publishes by itself, with the path.
    delete next.own.broken;
    delete next.own.codexBroken;
    if (!next.executables.includes(CODEX)) next.executables.push(CODEX);
    const publishes = next.seen.publishes;
    await next.list();
    await next.soon(async () => next.seen.publishes > publishes);
    await next.soon(async () => (await next.available()).every(Boolean));
    await next.settled();
    expect(await next.ids()).toEqual(kept.ids);
  });
}

test('a look from before Claude Code’s plugin started answers only after the newer one: the list stays, with the path of the own copy', async () => {
  const { computer } = await setUp();
  const good = { list: await computer.manifest(), command: await computer.wrapper('deepseek') };
  const early = Promise.withResolvers<void>();
  computer.own.started = false;
  computer.own.held = early.promise;
  const next = await computer.restart();

  const first = next.list();
  await Bun.sleep(300);
  next.own.started = true;
  await next.list();
  early.resolve();
  await first;
  await next.afterStart();

  expect(good.command).toContain('/fixture/own/claude');
  expect({ list: await next.manifest(), command: await next.wrapper('deepseek') }).toEqual(good);
});

for (const [what, fail] of [
  ['its search fails', (own: Kept['own']) => (own.broken = new Error('not read'))],
  ['its plugin is off', (own: Kept['own']) => (own.started = false)],
] as const) {
  test(`Claude Code has only a runtime made by hand, and ${what}: a login that runs in Codex stays there`, async () => {
    const computer = await emptyComputer(undefined, {
      runtimes: { 'by-hand': { login: 'deepseek', profile: 'ferretry-claude' } },
    });
    computer.executables.push(CODEX);
    await computer.saveKey('deepseek');
    await computer.saveKey('openrouter', ['claude-code', 'codex'], true);
    await computer.soon(async () => Object.keys(await computer.tools()).length === 2);
    await computer.settled();
    expect(await computer.tools()).toEqual({ 'by-hand': 'claude', openrouter: 'codex' });

    fail(computer.own);
    const next = await computer.restart();
    await next.afterStart();
    await next.settled();

    expect(await next.tools()).toEqual({ 'by-hand': 'claude', openrouter: 'codex' });
    expect((await next.start('openrouter')).refused).toBeUndefined();
  });
}

test('a publish before the plugin that owns Claude Code has started, or while its folder cannot be read, takes no row out', async () => {
  const { computer, kept } = await setUp();
  const good = await computer.manifest();
  const noAnswer = [
    () => (computer.own.started = false),
    () => (computer.own.started = true),
    () => (computer.own.broken = new Error('the folder cannot be read')),
  ];

  for (const next of noAnswer) {
    next();
    await computer.clock.advance(17_000);
    await computer.publishNow();
    expect(await computer.published()).toEqual(['deepseek']);
    expect({ ids: await computer.ids(), homes: await computer.homes() }).toEqual(kept);
    // Not written at all while the plugin has not started.
    if (!computer.own.started) expect(await computer.manifest()).toBe(good);
  }

  delete computer.own.broken;
  await computer.publishNow();
  expect({ ids: await computer.ids(), homes: await computer.homes() }).toEqual(kept);
});

test('the search for Claude Code fails while the daemon runs: a ferret still gets its model, and the command in a terminal refuses until the search answers', async () => {
  const { computer } = await setUp();
  const good = await computer.wrapper('deepseek');
  expect(good).toContain('/fixture/own/claude');
  computer.own.broken = new Error('the folder cannot be read');
  await computer.clock.advance(17_000);
  await computer.afterStart();
  expect(await computer.available()).toEqual([false]);
  expect(await computer.wrapper('deepseek')).toContain('Ferretry could not look for Claude Code on this machine');
  expect(await computer.wrapper('deepseek')).not.toMatch(/^\s*exec /mu);
  expect((await computer.start('deepseek', 'auto')).env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);

  delete computer.own.broken;
  await computer.list();
  await computer.soon(async () => (await computer.available())[0] === true);
  await computer.settled();
  expect(await computer.wrapper('deepseek')).toBe(good);
});

test('the plugin that owns Claude Code is off: the row stays and says why it cannot start; when it is back, the daemon publishes by itself', async () => {
  const { computer, kept } = await setUp();
  computer.own.started = false;
  await computer.clock.advance(17_000);
  await computer.afterStart();
  expect(await computer.published()).toEqual(['deepseek']);
  expect(await computer.available()).toEqual([false]);
  expect({ ids: await computer.ids(), homes: await computer.homes() }).toEqual(kept);
  // Ferrets has no such harness then, so no start gets this far; the row says it for a wrapper run in a terminal.
  expect(await computer.manifest()).toMatch(/"unavailableReason": ?"[^"]+"/u);

  computer.own.started = true;
  await computer.clock.advance(17_000);
  // Nothing is started and nothing is edited: a page looks at the runtimes.
  await computer.list();
  await computer.soon(async () => (await computer.available())[0] === true);

  expect({ ids: await computer.ids(), homes: await computer.homes() }).toEqual(kept);
  expect((await computer.start('deepseek', 'auto')).env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});

test('a runtime made by hand whose tool was looked for and is not there keeps the plain command, as before; with no answer it refuses', async () => {
  const computer = await emptyComputer(undefined, {
    runtimes: { 'by-hand': { login: 'deepseek', profile: 'ferretry-claude' } },
  });
  await computer.saveKey('deepseek');
  await computer.settled();

  // The owner's own terminal may find a tool that the daemon does not.
  expect(await computer.wrapper('by-hand')).toMatch(/^\s*exec '?claude'?( |$)/mu);

  computer.own.broken = new Error('the folder cannot be read');
  await computer.clock.advance(17_000);
  await computer.afterStart();
  expect(await computer.wrapper('by-hand')).toContain('Ferretry could not look for Claude Code on this machine');
  expect(await computer.wrapper('by-hand')).not.toMatch(/^\s*exec /mu);
});

test('a list that lost its runtimes before the update: the publish after the start puts them back', async () => {
  const { computer } = await setUp();
  const good = await computer.homes();
  await computer.loseList();
  expect(await computer.published()).toEqual([]);

  await computer.clock.advance(17_000);
  await computer.afterStart();

  expect(await computer.published()).toEqual(['deepseek']);
  // Its id was lost with the row, so it is a new one: nothing says whose the folder was.
  expect(await computer.homes()).not.toEqual(good);
  expect((await computer.start('deepseek', 'auto')).env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});

test('two auto starts at once wait for one publish, and both go', async () => {
  const computer = await installedByHand();
  const held = Promise.withResolvers<void>();
  computer.seen.held = held.promise;
  const before = computer.seen.publishes;

  const starts = Promise.all([computer.start('deepseek', 'auto'), computer.start('deepseek', 'auto')]);

  expect(await ended(starts)).toBe(false);
  expect(computer.seen.publishes).toBe(before + 1);
  held.resolve();
  for (const start of await starts) expect(start.env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
  expect(computer.seen.publishes).toBe(before + 1);
});

test('the row never comes: an auto start is refused after 3 seconds and asks for no second publish; an interactive one waits for nothing', async () => {
  const computer = await installedByHand();
  computer.seen.held = new Promise<void>(() => {});
  const before = computer.seen.publishes;

  const start = computer.start('deepseek', 'auto');

  expect(await ended(start)).toBe(false);
  await computer.clock.advance(2_999);
  expect(await ended(start)).toBe(false);
  await computer.clock.advance(1);
  expect((await start).refused).toStartWith(NOT_CHECKED);
  expect(computer.seen.publishes).toBe(before + 1);
  expect(computer.checks()).toEqual([
    'an auto start of runtime deepseek could not be checked at once (it had no published row yet): it was refused',
  ]);
  const interactive = computer.start('deepseek');
  expect(await ended(interactive)).toBe(true);
  expect((await interactive).refused).toContain('was not started');
});

test('the publish leaves no row: an auto start is refused at once, with no time passed', async () => {
  const computer = await installedByHand();
  computer.seen.broken = new Error('the disk is full');

  expect((await computer.start('deepseek', 'auto')).refused).toStartWith(NOT_CHECKED);
});

test('the published list cannot be read: an auto start waits for its repair and goes', async () => {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  await computer.install();
  await computer.settled();
  await computer.damage();
  const before = computer.seen.publishes;

  expect((await computer.start('deepseek', 'auto')).env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
  expect(computer.seen.publishes).toBe(before);
  expect(computer.checks()).toEqual([
    'an auto start of runtime deepseek could not be checked at once (the published list could not be read): it could a moment later',
  ]);
});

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
