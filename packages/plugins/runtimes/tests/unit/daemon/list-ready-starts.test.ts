import { afterEach, expect, test } from 'bun:test';
import type { RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost, type TestHost } from '@ferretry/kernel/testing';
import {
  fakeLogins,
  fakeLoginChanges,
  fakeLoginEnvImport,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { ModelCatalogSourcesSchema } from '@ferretry/plugin-logins/contract';
import { hostAssembly, runtimesDaemon } from '../../../daemon/index.ts';
import { cleanupWorlds, fleetWorld } from '../support/fleet-world.ts';
import { settingsOwners } from '../../support/settings-owners.ts';

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  await cleanupWorlds();
});

const SOURCES = ModelCatalogSourcesSchema.parse({
  catalogs: {
    anthropic: {
      id: 'anthropic',
      origin: 'built-in',
      label: 'Anthropic',
      docs: 'https://example.invalid/anthropic',
      verified: '2027-01-01',
      claude: {
        models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', tier: 'best', default: true, efforts: ['high'] }],
      },
    },
  },
  presets: [],
});

const WITH_CODEX = ModelCatalogSourcesSchema.parse({
  ...SOURCES,
  catalogs: {
    ...SOURCES.catalogs,
    openai: {
      id: 'openai',
      origin: 'built-in',
      label: 'OpenAI',
      docs: 'https://example.invalid/openai',
      verified: '2027-01-01',
      codex: { models: [{ id: 'gpt-6-sol', label: 'GPT-6 Sol', tier: 'best', default: true, efforts: ['high'] }] },
    },
  },
});

const ENV = (id: string, harness: string) => ({
  id,
  kind: 'templates' as const,
  harness: HarnessKeySchema.parse(harness),
  env: { [`${id.toUpperCase().replaceAll('-', '_')}_KEY`]: `\${secret:${id.toUpperCase().replaceAll('-', '_')}_KEY}` },
});

/** Every tool besides Claude Code and Codex: each runs through its own plugin, and may spend a key Claude Code spends too. */
const TOOLS = ['acp', 'antigravity', 'copilot', 'dsh', 'ferretry-free', 'ferretry-strict', 'kiro', 'opencode'];
const keyOf = (tool: string) => `key-${tool}`;

class ToolFerrets extends FakeFerrets {
  override harnesses() {
    return ['claude-code', 'codex', ...TOOLS];
  }
  override harnessFacts(key: string) {
    if (!TOOLS.includes(key)) return super.harnessFacts(key);
    return {
      displayName: key,
      instructionFile: 'RULES.md',
      skillsDir: 'skills',
      mcp: { format: 'json' as const, file: 'mcp.json' },
      transcriptFormat: key,
      catalogHalf: key,
    };
  }
  harnessRuntime(key: string) {
    if (!TOOLS.includes(key)) return undefined;
    return {
      binary: key,
      homeEnv: {},
      detect: async () => ({ found: true as const, binary: `/fixture/bin/${key}`, version: '1.0.0' }),
      models: async () => ({ choices: [{ id: 'provider/model', label: 'Model' }], default: 'provider/model' }),
    };
  }
}

/** `fresh`: a new install with only these keys, so nothing but the key's own tool was chosen by anybody. */
async function world(tools: readonly string[] = [], fresh = false, saved?: string) {
  const logins = fakeLogins([
    ...tools.map(tool => sampleLogin(keyOf(tool), { store: 'environment', harnesses: ['claude-code', tool] })),
    ...(fresh
      ? []
      : [
          sampleLogin('claude-you', { store: 'ferretry' }),
          sampleLogin('claude-two', { store: 'ferretry' }),
          sampleLogin('claude-three', { store: 'ferretry' }),
          sampleLogin('codex-main', { harness: 'codex', harnesses: ['codex'], store: 'ferretry' }),
          sampleLogin('zai-glm', { store: 'environment', harnesses: ['claude-code'] }),
          sampleLogin('both-key', { store: 'environment', harnesses: ['claude-code', 'codex'] }),
        ]),
  ]);
  logins.setTemplates([
    ...tools.map(tool => ENV(keyOf(tool), 'claude-code')),
    ENV('zai-glm', 'claude-code'),
    ENV('both-key', 'claude-code'),
  ]);
  logins.setModelSources(tools.length === 0 ? SOURCES : WITH_CODEX);
  const w = await fleetWorld();
  let source: RuntimeStartSource | undefined;
  const daemon = runtimesDaemon(ctx => hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: w.roots } } as never));
  const host = await testHost({
    plugins: [
      ...settingsOwners(),
      {
        ...daemon,
        build(ctx) {
          const half = daemon.build!(ctx as Parameters<NonNullable<typeof daemon.build>>[0]);
          source = half.hooks?.['runtime.start:runtimes'] as RuntimeStartSource;
          return half;
        },
      },
    ],
    fakes: {
      ferrets: tools.length === 0 ? new FakeFerrets() : new ToolFerrets(),
      logins,
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: Object.assign(new StandInAdmission(() => ownerStanding())),
    config: {
      ...(saved === undefined ? {} : { 'runtimes.yaml': { defaultRuntime: saved } }),
      runtimes: {
        ...Object.fromEntries(
          tools.map(tool => [`on-${tool}`, { harness: tool, login: keyOf(tool), profile: 'plain' }]),
        ),
        ...(fresh
          ? {}
          : {
              'claude-default': { login: 'claude-you', profile: 'default' },
              // A runtime whose tool is not installed on this machine (only claude is).
              'codex-work': { login: 'codex-main', profile: tools.length === 0 ? 'default' : 'codex' },
              // A runtime whose name is not its login's.
              'claude-zai-glm': { login: 'zai-glm', profile: 'default' },
              // A runtime file that names its harness: a start asks its login whether that harness may spend it.
              'claude-pinned': { login: 'claude-three', harness: 'claude-code', profile: 'default' },
            }),
      },
      profiles: {
        plain: { contents: [] },
        codex: { contents: ['modelSets/codex'] },
        default: { contents: ['modelSets/heavy'] },
      },
      'model-sets': {
        codex: { models: ['gpt-6-sol'], default: 'gpt-6-sol' },
        heavy: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' },
      },
    },
    ownerHome: w.person,
    executables: ['/fixture/bin/claude', ...(tools.length === 0 ? [] : ['/fixture/bin/codex'])],
    searchPath: '/fixture/bin',
    spawn: () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }) as never,
  });
  hosts.push(host);
  if (source === undefined) throw new Error('no start source');
  return { host, source, logins };
}

const listed = async (host: TestHost) =>
  (await host.request('GET', '/v1/runtimes')).json<{
    runtimes: { name: string; launch: { available: boolean; reason?: string } }[];
  }>().runtimes;

/** Starts every runtime the list calls ready, by the name the list shows; answers the ones that were refused. */
async function refusedReady(host: TestHost, source: RuntimeStartSource): Promise<string[]> {
  const refused: string[] = [];
  for (const row of (await listed(host)).filter(entry => entry.launch.available)) {
    const started = await source.resolve(row.name);
    if (!started.ok) refused.push(`${row.name}: ${started.sentence}`);
  }
  return refused;
}

test('every runtime the list calls ready starts by the name the list shows', async () => {
  const { host, source } = await world();
  const ready = (await listed(host)).filter(entry => entry.launch.available).map(entry => entry.name);

  // Files with a name of their own, a login derived runtime and a login whose CLI is not installed (codex-main: none).
  expect(ready).toEqual(expect.arrayContaining(['claude-default', 'claude-zai-glm', 'claude-two']));
  expect(await refusedReady(host, source)).toEqual([]);
});

test('over every harness: a key another tool also spends keeps its Claude runtime, listed ready and started', async () => {
  // The owner's DeepSeek (also under dsh) and GLM (also under OpenCode): the list showed them, a start said "no runtime
  // claude-deepseek exists on this machine", because each derived the runtimes from its own reading of the files.
  const { host, source } = await world(TOOLS);
  const ready = (await listed(host)).filter(entry => entry.launch.available).map(entry => entry.name);

  expect(ready).toEqual(
    expect.arrayContaining(['claude-default', 'codex-work', ...TOOLS.flatMap(tool => [keyOf(tool), `on-${tool}`])]),
  );
  expect(await refusedReady(host, source)).toEqual([]);
});

/** The default as a start takes it (no runtime named) and as the machine page shows it. */
const defaults = async ({ host, source }: Awaited<ReturnType<typeof world>>) => {
  const named = await source.defaultRuntime?.();
  const started = named === undefined ? undefined : await source.resolve(named);
  const machine = (await host.request('GET', '/v1/runtimes/machine')).json<{ defaultRuntime: string | null }>();
  return { started: started?.ok === true ? named : started?.sentence, shown: machine.defaultRuntime };
};

test('the tool a person chose for a key is the default, never the Claude runtime made from the same key', async () => {
  // The owner's fresh install: one GLM key, set up on Ferretry's own tool, and Claude Code came up as the default.
  expect(await defaults(await world(['ferretry-strict'], true))).toEqual({
    started: 'on-ferretry-strict',
    shown: 'on-ferretry-strict',
  });
});

test('a default the person saved stays, and a key with no chosen tool still has its made runtime as the default', async () => {
  expect(await defaults(await world(['dsh'], true, keyOf('dsh')))).toEqual({
    started: keyOf('dsh'),
    shown: keyOf('dsh'),
  });
  expect(await defaults(await world(['dsh'], true, 'on-dsh'))).toEqual({ started: 'on-dsh', shown: 'on-dsh' });
  expect(await defaults(await world())).toEqual({ started: 'claude-default', shown: 'claude-default' });
});

test('a saved default that is gone counts as none: the chosen tool, and claude-default on whatever tool it runs in', async () => {
  const gone = await world(['ferretry-strict'], true, 'no-longer-here');
  expect(await defaults(gone)).toEqual({ started: 'on-ferretry-strict', shown: 'on-ferretry-strict' });
  gone.host.setConfig('runtimes', {
    'claude-default': { harness: 'ferretry-strict', login: keyOf('ferretry-strict'), profile: 'plain' },
  });
  expect(await defaults(gone)).toEqual({ started: 'claude-default', shown: 'claude-default' });
  gone.host.setConfig('runtimes.yaml', {});
  expect(await defaults(gone)).toEqual({ started: 'claude-default', shown: 'claude-default' });
});

test('a login that went away since the last read is not listed ready, and every ready runtime still starts', async () => {
  const { host, source, logins } = await world();
  expect((await listed(host)).some(entry => entry.name === 'claude-two' && entry.launch.available)).toBe(true);

  // No change event reaches Runtimes: the next list must still agree with what a start would find.
  logins.setLogins((await logins.list()).logins.filter(login => login.id !== 'claude-two'));

  expect((await listed(host)).some(entry => entry.name === 'claude-two' && entry.launch.available)).toBe(false);
  expect(await refusedReady(host, source)).toEqual([]);
});

test('a runtime whose login needs signing in is refused with that, never with "does not exist"', async () => {
  const { source, logins } = await world();
  logins.setLogins(
    (await logins.list()).logins.map(login =>
      login.id === 'claude-two'
        ? sampleLogin('claude-two', {
            store: 'ferretry',
            status: {
              word: 'needs_sign_in',
              label: 'Sign in',
              reason: 'not_signed_in',
              explanation: 'x',
              lastCheckInconclusive: false,
            },
          })
        : login,
    ),
  );

  const started = await source.resolve('claude-two');

  expect(started.ok).toBe(false);
  expect(started.ok ? '' : started.sentence).toContain('needs sign-in');
  expect(started.ok ? '' : started.sentence).not.toContain('does not exist');
});

test('a runtime whose tool is not installed is neither listed ready nor started, with one plain reason', async () => {
  const { host, source } = await world();

  const row = (await listed(host)).find(entry => entry.name === 'codex-work');
  const started = await source.resolve('codex-work');

  expect(row?.launch.available).toBe(false);
  expect(started.ok).toBe(false);
  expect(started.ok ? '' : started.sentence).toContain('Codex is not installed');
});

test('a runtime file that names its harness is not listed ready when its login refuses that harness, with the start’s reason', async () => {
  const { host, source, logins } = await world();
  const refusal = 'Login claude-three cannot be spent by claude-code; pick another login';
  logins.launchRefusal = async (id, harness) =>
    id === 'claude-three' && harness === 'claude-code' ? refusal : undefined;

  const row = (await listed(host)).find(entry => entry.name === 'claude-pinned');
  const started = await source.resolve('claude-pinned');

  expect(row?.launch.available).toBe(false);
  expect(row?.launch.reason).toBe(refusal);
  expect(started.ok).toBe(false);
  expect(started.ok ? '' : started.sentence).toContain(refusal);
  expect(await refusedReady(host, source)).toEqual([]);
});
