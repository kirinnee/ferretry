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

const ENV = (id: string, harness: string) => ({
  id,
  kind: 'templates' as const,
  harness: HarnessKeySchema.parse(harness),
  env: { [`${id.toUpperCase().replaceAll('-', '_')}_KEY`]: `\${secret:${id.toUpperCase().replaceAll('-', '_')}_KEY}` },
});

async function world() {
  const logins = fakeLogins([
    sampleLogin('claude-you', { store: 'ferretry' }),
    sampleLogin('claude-two', { store: 'ferretry' }),
    sampleLogin('claude-three', { store: 'ferretry' }),
    sampleLogin('codex-main', { harness: 'codex', harnesses: ['codex'], store: 'ferretry' }),
    sampleLogin('zai-glm', { store: 'environment', harnesses: ['claude-code'] }),
    sampleLogin('both-key', { store: 'environment', harnesses: ['claude-code', 'codex'] }),
  ]);
  logins.setTemplates([ENV('zai-glm', 'claude-code'), ENV('both-key', 'claude-code')]);
  logins.setModelSources(SOURCES);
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
      ferrets: new FakeFerrets(),
      logins,
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: Object.assign(new StandInAdmission(() => ownerStanding())),
    config: {
      runtimes: {
        'claude-default': { login: 'claude-you', profile: 'default' },
        // A runtime whose tool is not installed on this machine (only claude is).
        'codex-work': { login: 'codex-main', profile: 'default' },
        // A runtime whose name is not its login's.
        'claude-zai-glm': { login: 'zai-glm', profile: 'default' },
        // A runtime file that names its harness: a start asks its login whether that harness may spend it.
        'claude-pinned': { login: 'claude-three', harness: 'claude-code', profile: 'default' },
      },
      profiles: { default: { contents: ['modelSets/heavy'] } },
      'model-sets': { heavy: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
    },
    ownerHome: w.person,
    executables: ['/fixture/bin/claude'],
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
