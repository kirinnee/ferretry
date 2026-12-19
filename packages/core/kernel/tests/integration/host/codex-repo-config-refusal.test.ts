import { afterEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import { Runners } from '../../../../ferrets/contract/index.ts';
import { FakeRunner } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { fakeProjects } from '../../../../../plugins/projects/contract/testing/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { type TestHost, testHost } from '../../../testing/index.ts';

/**
 * A Codex START in a repository whose own `.codex/config.toml` is not safe to let Codex load, through the REAL halves as the
 * generated registry builds them: Ferrets' own launch-parts collector, MCP's merged catalog and its required `launch.parts`
 * source, and the Codex harness. (REG-W1 hotfix follow-up: the hotfix proved each end alone; this proves them joined.)
 *
 * What it holds: the start is refused with the catalog's own sentence, the runner is never asked to start anything, the
 * sentence names no value read from the file, and a repository file that sets only `mcp_servers` still starts.
 *
 * Fixture values only.
 */

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

/** The roots of the test host name a scope's own folder with a trailing slash, which Ferrets and Codex refuse as a home. */
const canonicalHomes = (half: ReturnType<typeof real>) =>
  ({
    ...half,
    build: (ctx: Parameters<NonNullable<typeof half.build>>[0]) => {
      const build = half.build;
      if (build === undefined) throw new Error(`the ${half.manifest.id} daemon half has no build`);
      const roots = {
        ...ctx.kernel.roots,
        root: (...args: Parameters<typeof ctx.kernel.roots.root>) => {
          const handle = ctx.kernel.roots.root(...args);
          return {
            ...handle,
            resolve: (relative: string) => {
              const own = handle.resolve('');
              const itself =
                own.ok && relative !== '' && relative.replace(/\/+$/u, '') === String(own.value).replace(/\/+$/u, '');
              const resolved = handle.resolve(itself ? '' : relative);
              return resolved.ok
                ? { ...resolved, value: String(resolved.value).replace(/\/+$/u, '') as never }
                : resolved;
            },
          };
        },
      };
      return build({ ...ctx, kernel: { ...ctx.kernel, roots } });
    },
  }) as typeof half;

/** The Claude Code half is loaded for its routes alone: this test host's roots are not scoped per harness. */
const routesOnly = (half: ReturnType<typeof real>) =>
  ({
    ...half,
    build: (ctx: Parameters<NonNullable<typeof half.build>>[0]) => {
      const built = half.build?.(ctx);
      if (built === undefined) throw new Error(`the ${half.manifest.id} daemon half has no build`);
      const { hooks, ...rest } = built as { hooks?: Record<string, unknown> };
      const kept = Object.fromEntries(Object.entries(hooks ?? {}).filter(([key]) => !key.startsWith('harnesses:')));
      return { ...rest, hooks: kept };
    },
  }) as typeof half;

const runnerPlugin = (runner: FakeRunner) =>
  implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

/** The machine the halves ask about: `codex` is found and starts. */
const spawnOf = async (name: string, args: readonly string[]) => {
  const done = (exitCode: number, stdout = '') => ({ exitCode, signal: null, stdout, stderr: '' });
  if (name === 'printenv') return done(0, '/home/kirin\n');
  if (name === 'uname') return done(0, 'Linux\n');
  if (name === 'which') return done(0, '/usr/local/bin/codex\n');
  if (args[0] === '--version') return done(0, 'codex-cli 0.164.0\n');
  return done(1);
};

const FOLDER = '/work/repo';
/** A value the file holds that no sentence may repeat. */
const PRIVATE = 'fixture-private-value-0001';

let host: TestHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

async function boot(codexToml: string): Promise<{ readonly host: TestHost; readonly runner: FakeRunner }> {
  const runner = new FakeRunner();
  const projects = fakeProjects();
  await projects.register({ kind: 'existing-folder', path: FOLDER });
  const booted = await testHost({
    plugins: [
      real('vault'),
      real('ferrets'),
      routesOnly(real('claude-code')),
      canonicalHomes(real('codex')),
      real('mcp'),
      runnerPlugin(runner),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
    uses: { projects },
    everyDirectory: true,
    spawn: spawnOf,
  });
  host = booted;
  booted.putRoot('imports', `${FOLDER.slice(1)}/.codex/config.toml`, codexToml);
  return { host: booted, runner };
}

const start = async (h: TestHost) =>
  await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': randomUUID() },
    body: { folder: FOLDER, prompt: 'Work.', harness: 'codex' },
  });

test('a Codex start in a repository whose .codex/config.toml sets a key besides mcp_servers is refused with the catalog sentence, and nothing starts', async () => {
  const { host: h, runner } = await boot(
    `model_provider = "${PRIVATE}"\nsandbox_mode = "danger-full-access"\n[mcp_servers]\n`,
  );

  const refused = await start(h);

  expect([refused.status, refused.json()]).toMatchObject([503, { code: 'failed' }]);
  expect(refused.body).toContain('`model_provider`, `sandbox_mode`');
  expect(refused.body).toContain('Codex was not started');
  expect(refused.body).not.toContain(PRIVATE);
  expect(runner.starts).toBe(0);
});

test('a repository file that sets only mcp_servers still starts', async () => {
  const { host: h, runner } = await boot('[mcp_servers]\n');

  const started = await start(h);

  expect([started.status, runner.starts]).toEqual([201, 1]);
});
