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
import { ProfileClaudeSettingsSource } from '../../../contract/index.ts';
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
  /** `held`: a publish waits for it before it begins. */
  const seen: { publishes: number; broken?: Error; held?: Promise<void> } = { publishes: 0 };
  /** Ferretry's own copy of Claude Code, which Claude Code's plugin knows of, and whether that plugin has started. */
  const own: { path?: string; started: boolean; broken?: Error } = { started: true };
  let hooks: Record<string, unknown> | undefined;
  const daemon = runtimesDaemon(ctx => {
    const provider = (hook: never, key: never): unknown => {
      const given = ctx.hooks.provider(hook, key) as 'unavailable' | { readonly kit?: object };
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
      kernel: { ...ctx.kernel, roots: world.roots },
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
    /** The owner removes a runtime in Settings. */
    remove: async (name: string) => {
      const change = { kind: 'runtime.remove', name };
      const staged = await host.request('POST', '/v1/runtimes/proposals', { body: { change } });
      const { proposalId, id } = staged.json<{ proposalId?: string; id?: string }>();
      expect(
        (await host.request('POST', `/v1/runtimes/proposals/${proposalId ?? id}/apply`, { body: {} })).status,
      ).toBe(200);
      await host.settle();
    },
    /** Something published the fleet from its files. */
    publishNow: async () => {
      const before = seen.publishes;
      host.emit(LoginChanged, { loginId: 'deepseek' as never, change: 'edited' });
      await host.settle();
      await soon(async () => seen.publishes > before);
      await Bun.sleep(300);
    },
    /** What Logins says of its logins now, and that it changed. */
    loginsNow: async (views: Parameters<typeof logins.setLogins>[0], change: 'removed' | 'status') => {
      logins.setLogins(views);
      const before = seen.publishes;
      host.emit(LoginChanged, { loginId: 'deepseek' as never, change });
      await host.settle();
      await soon(async () => seen.publishes > before);
      await host.settle();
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

for (const [who, mode] of [
  ['by hand', 'interactive'],
  ['by itself', 'auto'],
] as const) {
  test(`a restart, and the runtimes are asked for before the plugin that owns Claude Code has started: the row stays, and the first start ${who} goes at once`, async () => {
    const computer = await emptyComputer();
    await computer.saveKey('deepseek');
    computer.own.path = '/fixture/own/claude';
    await computer.checkAgain();
    await computer.soon(async () => (await computer.published()).includes('deepseek'));
    await computer.settled();
    // What a restart is to the lookup: nothing it found before counts any more.
    await computer.clock.advance(17_000);

    computer.own.started = false;
    await computer.list();
    computer.own.started = true;
    await computer.afterStart();

    expect(await computer.published()).toEqual(['deepseek']);
    const publishes = computer.seen.publishes;
    expect((await computer.start('deepseek', mode)).env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
    expect(computer.seen.publishes).toBe(publishes);
    expect(computer.checks()).toEqual([]);
  });
}

/** A key and Ferretry's own copy of Claude Code, its runtime published. `beside`: a second key, for Codex, which is not here. */
async function setUp(beside = false) {
  const computer = await emptyComputer();
  if (beside) await computer.saveKey('openrouter', ['codex']);
  await computer.saveKey('deepseek', ['claude-code'], beside);
  computer.own.path = '/fixture/own/claude';
  await computer.checkAgain();
  await computer.soon(async () => (await computer.published()).includes('deepseek'));
  await computer.settled();
  const kept = { ids: await computer.ids(), homes: await computer.homes() };
  expect(Object.keys(kept.ids)).toEqual(['deepseek']);
  return { computer, kept };
}

test('five restarts, the tool gone and back each time: the same id and the same folder', async () => {
  const { computer, kept } = await setUp();

  for (let restart = 1; restart <= 5; restart += 1) {
    delete computer.own.path;
    await computer.clock.advance(17_000);
    await computer.afterStart();
    expect(await computer.published()).toEqual([]);
    expect(await computer.ids()).toEqual(kept.ids);

    computer.own.path = '/fixture/own/claude';
    await computer.clock.advance(17_000);
    await computer.afterStart();
    expect(await computer.published()).toEqual(['deepseek']);
    expect({ ids: await computer.ids(), homes: await computer.homes() }).toEqual(kept);
  }
});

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
    expect(await computer.manifest()).toBe(good);
  }

  delete computer.own.broken;
  await computer.publishNow();
  expect({ ids: await computer.ids(), homes: await computer.homes() }).toEqual(kept);
});

test('the search for Claude Code fails after the start: the list stays as it is and a start goes; when it answers again, the daemon publishes by itself', async () => {
  const { computer } = await setUp();
  const good = await computer.manifest();
  computer.own.broken = new Error('the folder cannot be read');
  await computer.clock.advance(17_000);
  await computer.afterStart();
  expect(await computer.manifest()).toBe(good);
  expect((await computer.start('deepseek', 'auto')).env?.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);

  delete computer.own.broken;
  const publishes = computer.seen.publishes;
  await computer.list();
  await computer.soon(async () => computer.seen.publishes > publishes);
  await computer.settled();
  expect(await computer.published()).toEqual(['deepseek']);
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

test('the login needs signing in, and is signed in again: the same id and the same folder', async () => {
  const { computer, kept } = await setUp();
  const { logins } = await computer.logins.list();

  await computer.loginsNow(
    logins.map(login => ({ ...login, status: { ...login.status, word: 'needs_sign_in' as const } })),
    'status',
  );
  expect(await computer.published()).toEqual([]);
  await computer.loginsNow(logins, 'status');

  expect({ ids: await computer.ids(), homes: await computer.homes() }).toEqual(kept);
});

test('the owner removes the runtime: its id ends', async () => {
  const { computer } = await setUp();

  await computer.remove('deepseek');

  expect(await computer.ids()).toEqual({});
});

for (const [when, away, beside] of [
  ['beside another login', false, true],
  ['beside another login, while its runtime is not there', true, true],
  ['the only one there is', false, false],
] as const) {
  test(`the owner removes a login, ${when}: its runtime's id ends, and the same login added again gets a new runtime`, async () => {
    const { computer, kept } = await setUp(beside);
    const { logins } = await computer.logins.list();
    if (away) {
      delete computer.own.path;
      await computer.clock.advance(17_000);
      await computer.afterStart();
      expect(await computer.published()).toEqual([]);
    }

    await computer.loginsNow(
      logins.filter(login => (login.id as string) !== 'deepseek'),
      'removed',
    );
    // With no login left the computer is not set up, and nothing is published: the next publish ends the id.
    if (beside) expect(await computer.ids()).toEqual({});

    computer.own.path = '/fixture/own/claude';
    await computer.clock.advance(17_000);
    await computer.loginsNow(logins, 'status');
    expect(await computer.published()).toEqual(['deepseek']);
    expect((await computer.ids()).deepseek?.id).not.toBe(kept.ids.deepseek?.id);
  });
}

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
