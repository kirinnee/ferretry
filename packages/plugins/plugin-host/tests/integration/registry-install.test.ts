/** The real daemon, fenced source root, bundled child and the open RegistryParts hook. */
import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, writeFile, mkdir, symlink, link, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { AdmissionPort, GatePort } from '@ferretry/core-gate/contract';
import { FakeGate, ownerStandingWithPasskey, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { type ApiRequest, headersFrom, OutputGuardPort, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { RegistryParts, type RegistryPartProvider } from '@ferretry/plugin-registry/contract';
import plugin from '../../daemon/index.ts';
import { packageOf, partOf, provenance, target } from '../unit/registry-support.ts';
import { removeTree } from '../unit/support.ts';

const hosts: RunningHost[] = [];
const parents: string[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  for (const parent of parents.splice(0)) await removeTree(parent);
});
const core = (id: string, provides: Record<string, any>) =>
  definePlugin({ id, title: id, version: '5.0.0', api: 5, core: true, kinds: [], provides });
async function boot(existing?: string) {
  const parent = existing ?? (await mkdtemp(join(tmpdir(), 'fy-plugin-registry-')));
  if (existing === undefined) parents.push(parent);
  const home = join(parent, 'home');
  let provider!: () => RegistryPartProvider;
  const registry = definePlugin({
    id: 'registry',
    title: 'Registry',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { offers: [{ hook: RegistryParts }] },
  });
  const result = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(core('gate', { admission: AdmissionPort, gate: GatePort }), {
        build: () => ({
          provides: { admission: new StandInAdmission(() => ownerStandingWithPasskey()), gate: new FakeGate() },
        }),
      }),
      implementDaemon(core('asks', { asks: AsksPortV2 }), { build: () => ({ provides: { asks: new StubAsksV2() } }) }),
      implementDaemon(core('vault', { outputGuard: OutputGuardPort }), {
        build: () => ({
          provides: { outputGuard: { stamp: () => ({ generation: 0, targets: [] }), stillShowable: () => true } },
        }),
      }),
      implementDaemon(registry, {
        build: ctx => {
          provider = () => {
            const found = ctx.hooks.provider(RegistryParts, 'plugin');
            if (found === 'unavailable') throw new Error('plugin provider missing');
            return found;
          };
          return {};
        },
      }),
      plugin,
    ],
    adapters: realAdapters(home, () => {}, {
      binary: 'fy',
      sealedEnv: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
    }),
  });
  if (result.kind !== 'running') throw new Error(result.sentence);
  hosts.push(result.host);
  return { host: result.host, provider: provider(), parent, home };
}
async function send(host: RunningHost, method: string, path: string, body?: unknown) {
  const request: ApiRequest = {
    method,
    path,
    query: queryFrom([]),
    headers: headersFrom({}),
    arrival: testArrival(owner()),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
  return await host.dispatch(request);
}
const wait = async (predicate: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await Bun.sleep(20);
  }
  throw new Error('plugin did not reach expected state');
};

test('a signed registry install waits, runs only after the normal passkey, updates without a restart, and removes', async () => {
  const { host, provider, home } = await boot();
  const pkg = packageOf();
  const daemon = pkg.files.find(file => file.path === 'daemon/index.ts')!;
  daemon.content = `export default { routes: { 'GET /v1/standup/hello': async () => ({ status: 200, text: 'hello from registry', headers: {} }) } };`;
  daemon.size = new TextEncoder().encode(daemon.content).length;
  const part = partOf(pkg);
  const prepared = await provider.prepare({ part, target, previous: undefined });
  const state = await prepared.apply({ provenance, bindings: {}, governance: undefined });
  expect((await send(host, 'GET', '/v1/standup/hello')).status).toBe(404);
  const list = JSON.parse((await send(host, 'GET', '/v1/plugins/added')).body);
  expect(list.plugins[0].state).toBe('pending-approval');
  const approved = await send(host, 'POST', '/v1/plugins/added/standup/approve', {
    hash: list.plugins[0].pending.hash,
  });
  expect(approved.status).toBe(200);
  await wait(async () => (await send(host, 'GET', '/v1/standup/hello')).status === 200);
  expect((await send(host, 'GET', '/v1/standup/hello')).body).toBe('hello from registry');
  const prior = { part, target, state };
  const next = partOf(packageOf('1.1.0'));
  const update = await provider.prepare({ part: next, target, previous: prior });
  const nextState = await update.apply({
    provenance: { ...provenance, version: 2 },
    bindings: {},
    governance: undefined,
  });
  expect((await send(host, 'GET', '/v1/standup/hello')).body).toBe('hello from registry');
  const removal = await provider.prepareRemove({ part: next, target, state: nextState });
  await removal.apply();
  expect((await send(host, 'GET', '/v1/standup/hello')).status).toBe(404);
  await expect(readFile(join(home, 'plugins/standup/manifest.ts'))).rejects.toThrow();
  await removal.rollback();
  expect((await send(host, 'GET', '/v1/standup/hello')).body).toBe('hello from registry');
}, 60_000);

test('real source reads refuse symbolic links and hard links by name, including links inside the folder', async () => {
  for (const kind of ['symbolic', 'hard']) {
    const { host, provider, home } = await boot();
    const part = partOf();
    const operation = await provider.prepare({ part, target, previous: undefined });
    const state = await operation.apply({ provenance, bindings: {}, governance: undefined });
    const folder = join(home, 'plugins/standup');
    if (kind === 'symbolic') await symlink(join(folder, 'manifest.ts'), join(folder, 'alias.ts'));
    else await link(join(folder, 'manifest.ts'), join(folder, 'alias.ts'));
    await expect(provider.prepareRemove({ part, target, state })).rejects.toThrow(/alias.ts|manifest.ts/u);
    await host.stop();
    hosts.splice(hosts.indexOf(host), 1);
  }
}, 60_000);

test('startup repairs the missing-folder crash point before scanning; dot staging folders never become plugins', async () => {
  const initial = await boot();
  const { parent, home } = initial;
  await initial.host.stop();
  hosts.splice(hosts.indexOf(initial.host), 1);
  const before = join(home, 'plugins/.registry-stage/standup/before');
  await mkdir(join(before, 'daemon'), { recursive: true });
  for (const file of packageOf().files) await writeFile(join(before, file.path), file.content);
  const { host } = await boot(parent);
  await wait(async () => {
    const row = JSON.parse((await send(host, 'GET', '/v1/plugins/added')).body).plugins.find(
      (plugin: { id: string }) => plugin.id === 'standup',
    );
    return row?.state === 'pending-approval';
  });
  expect(
    JSON.parse((await send(host, 'GET', '/v1/plugins/added')).body).plugins.map((plugin: { id: string }) => plugin.id),
  ).toEqual(['standup']);
}, 60_000);

test.each([false, true])(
  'restart clears an abandoned origin only when approval is also absent (approved: %s)',
  async approved => {
    const initial = await boot();
    const part = partOf();
    const install = await initial.provider.prepare({ part, target, previous: undefined });
    const state = await install.apply({ provenance, bindings: {}, governance: undefined });
    const receipt = { part, target, state };
    if (approved) {
      const row = JSON.parse((await send(initial.host, 'GET', '/v1/plugins/added')).body).plugins[0];
      expect(
        (await send(initial.host, 'POST', '/v1/plugins/added/standup/approve', { hash: row.pending.hash })).status,
      ).toBe(200);
    }
    await initial.host.stop();
    hosts.splice(hosts.indexOf(initial.host), 1);
    await rm(join(initial.home, 'plugins/standup'), { recursive: true, force: true });
    const restarted = await boot(initial.parent);
    await wait(async () =>
      approved
        ? JSON.parse((await send(restarted.host, 'GET', '/v1/plugins/added')).body).plugins.some(
            (entry: { id: string; state: string }) => entry.id === 'standup' && entry.state === 'running',
          )
        : (await restarted.provider.status!(receipt)) === 'removed',
    );
    expect(await restarted.provider.status!(receipt)).toBe(approved ? undefined : 'removed');
  },
  60_000,
);
