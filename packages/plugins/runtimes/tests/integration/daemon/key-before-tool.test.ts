/**
 * A KEY SAVED BEFORE ITS TOOL IS THERE (found by walking the first setup on an empty computer, 2026-12-22): the fleet is
 * published the moment the key is saved, with nothing in it, because Claude Code is not installed yet. Seventeen seconds later it
 * is, its runtime can start, and no file moved, so nothing published it. The first ferret was then handed no model and Claude Code
 * asked DeepSeek and OpenRouter for Claude Opus.
 *
 * Both ways of setup, Express and Advanced, are this same order at the daemon: the login, the tool, the start.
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
import { LoginChanged, ModelCatalogSourcesSchema } from '@ferretry/plugin-logins/contract';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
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

const CLAUDE = '/fixture/bin/claude';
const ADDRESS = {
  deepseek: 'https://api.deepseek.com/anthropic',
  openrouter: 'https://openrouter.ai/api',
} as const;
type Company = keyof typeof ADDRESS;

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
  const executables: string[] = [];
  const seen: { publishes: number; broken?: Error } = { publishes: 0 };
  let hooks: Record<string, unknown> | undefined;
  const daemon = runtimesDaemon(ctx => {
    const assembly = hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never);
    const catalog = new Proxy(assembly.catalog, {
      get(target, property) {
        if (property === 'publishFromFiles')
          return async () => {
            seen.publishes += 1;
            if (seen.broken !== undefined) throw seen.broken;
            return await target.publishFromFiles?.();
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
      ferrets: new FakeFerrets(),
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
  });
  hosts.push(host);
  if (hooks === undefined) throw new Error('the daemon was not built');
  const taken = hooks;
  const published = async () =>
    (JSON.parse(await readFile(join(world.fleet, 'manifest.json'), 'utf8')) as FleetManifest).runtimes.map(
      row => row.name as string,
    );
  return {
    clock,
    executables,
    seen,
    published,
    /** The key is saved, and Logins says so: what publishes the fleet. */
    saveKey: async (company: Company) => {
      logins.setLogins([sampleLogin(company, { store: 'environment', harnesses: ['claude-code'] })]);
      logins.setTemplates([
        {
          kind: 'templates',
          id: company,
          harness: 'claude-code',
          preset: company,
          env: { ANTHROPIC_BASE_URL: ADDRESS[company], ANTHROPIC_AUTH_TOKEN: '${secret:THE_KEY}' },
        },
      ]);
      const before = seen.publishes;
      host.emit(LoginChanged, { loginId: company as never, change: 'added' });
      await host.settle();
      const until = Date.now() + 20_000;
      while (seen.publishes === before || (await published().catch(() => undefined)) === undefined) {
        if (Date.now() > until) throw new Error('nothing was published after the key was saved');
        await Bun.sleep(20);
      }
    },
    /** One start, in the order Ferrets asks: which runtime, may it start, what is it launched with. */
    start: async (company: Company) => {
      const answer = await (taken['runtime.start:runtimes'] as RuntimeStartSource).resolve(company);
      if (!answer.ok) throw new Error(answer.sentence);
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
  test(`${company}: the key first, Claude Code 17 seconds later, and the first ferret asks for the key's own model`, async () => {
    const computer = await emptyComputer();
    await computer.saveKey(company);
    expect(await computer.published()).toEqual([]);

    await computer.clock.advance(17_000);
    computer.executables.push(CLAUDE);
    const first = await computer.start(company);

    expect(first.refused).toBeUndefined();
    expect(first.env.ANTHROPIC_MODEL).toMatch(model);
    expect(await computer.published()).toEqual([company]);

    // The next start finds it published and publishes nothing.
    const publishes = computer.seen.publishes;
    expect(await computer.start(company)).toEqual(first);
    expect(computer.seen.publishes).toBe(publishes);
  });
}

test('a publish that fails refuses the start and says why; the next try starts on its own model', async () => {
  const computer = await emptyComputer();
  await computer.saveKey('deepseek');
  await computer.clock.advance(17_000);
  computer.executables.push(CLAUDE);

  computer.seen.broken = new Error('the disk is full');
  expect((await computer.start('deepseek')).refused).toContain('the disk is full');

  computer.seen.broken = undefined;
  expect((await computer.start('deepseek')).env.ANTHROPIC_MODEL).toMatch(/^deepseek-/u);
});
