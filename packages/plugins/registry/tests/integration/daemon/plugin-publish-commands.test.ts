/** Public CLI handlers over two real daemon hosts, real state/roots/signatures and real plugin child processes. */
import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AsksPortV2 } from '../../../../../core/asks/contract/v2/index.ts';
import { StubAsksV2 } from '../../../../../core/asks/contract/testing/v2.ts';
import { AdmissionPort, GatePort } from '@ferretry/core-gate/contract';
import {
  FakeGate,
  ownerStandingWithPasskey,
  ownerStanding,
  StandInAdmission,
  ferretStanding,
} from '@ferretry/core-gate/contract/testing';
import { OutputGuardPort, headersFrom, queryFrom, type ApiRequest, type CallStanding } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon, type PluginClient, type VerbInvocation } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { VaultPort, SealedDocumentsPort } from '@ferretry/core-vault/contract';
import { FakeVault, FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { AccessPort } from '@ferretry/plugin-access/contract';
import { fakeAccess } from '@ferretry/plugin-access/contract/testing';
import { realDaemonRegistry, realCommandsRegistry } from '../../../../../../scripts/test/two-release/real-release.ts';
import daemon from '../../../daemon/index.ts';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const homes: string[] = [];
const hosts: RunningHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  for (const home of homes.splice(0)) {
    await Bun.spawn(['chmod', '-R', 'u+rwx', home], { stdout: 'ignore', stderr: 'ignore' }).exited;
    await rm(home, { recursive: true, force: true });
  }
});
const core = (id: string, provides: Record<string, any>) =>
  definePlugin({
    id,
    title: id,
    version: '5.0.0',
    api: 5,
    core: ['gate', 'vault', 'asks'].includes(id),
    kinds: [],
    provides,
  });
async function machine() {
  const registry = await realDaemonRegistry();
  const pluginHost = registry.daemonImplementations.find(half => half.manifest.id === 'plugin-host');
  if (pluginHost === undefined) throw new Error('The generated daemon has no Plugin Host');
  const commandRegistry = await realCommandsRegistry();
  const pluginEntry = commandRegistry.registry.plugins.find((entry: { id: string }) => entry.id === 'plugin-host');
  if (pluginEntry === undefined) throw new Error('The generated CLI has no Plugin Host');
  const pluginCli = await pluginEntry.load();
  const pluginManifest = await pluginEntry.manifest();
  const folder = await mkdtemp(join(tmpdir(), 'fy-plugin-publish-machine-'));
  homes.push(folder);
  const home = join(folder, 'home');
  let standing: CallStanding = ownerStandingWithPasskey();
  const result = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(core('gate', { admission: AdmissionPort, gate: GatePort }), {
        build: () => ({ provides: { admission: new StandInAdmission(() => standing), gate: new FakeGate() } }),
      }),
      implementDaemon(core('asks', { asks: AsksPortV2 }), { build: () => ({ provides: { asks: new StubAsksV2() } }) }),
      implementDaemon(core('access', { access: AccessPort }), {
        build: () => ({ provides: { access: fakeAccess() } }),
      }),
      implementDaemon(core('vault', { vault: VaultPort, sealed: SealedDocumentsPort, outputGuard: OutputGuardPort }), {
        build: () => ({
          provides: {
            vault: new FakeVault(),
            sealed: new FakeSealedDocuments(),
            outputGuard: { stamp: () => ({ generation: 0, targets: [] }), stillShowable: () => true },
          },
        }),
      }),
      daemon,
      pluginHost,
    ],
    adapters: realAdapters(home, () => {}, {
      binary: 'fy',
      sealedEnv: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
    }),
  });
  if (result.kind !== 'running') throw new Error(result.sentence);
  const host = result.host;
  hosts.push(host);
  const client: PluginClient = {
    async call(route, init) {
      const space = route.indexOf(' ');
      const method = route.slice(0, space);
      const path = route
        .slice(space + 1)
        .replace(/:([A-Za-z]+)/gu, (_, key) => encodeURIComponent(String(init?.params?.[key])));
      const request: ApiRequest = {
        method,
        path,
        query: queryFrom(Object.entries(init?.query ?? {})),
        headers: headersFrom({}),
        arrival: testArrival(owner()),
        text: async () => (init?.body === undefined ? '' : JSON.stringify(init.body)),
      };
      const response = await host.dispatch(request);
      if (response.status >= 400) throw new Error(`${response.status}: ${response.body}`);
      return JSON.parse(response.body) as never;
    },
    subscribe: () => () => {},
  };
  const run = async (verb: string, args: string[] = [], options: VerbInvocation['options'] = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const half = verb.startsWith('plugin ') ? pluginCli : cli;
    const declaration = verb.startsWith('plugin ') ? pluginManifest : manifest;
    const built = half.build!({
      manifest: declaration,
      client,
      io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text), isTty: false },
      readText: async (path: string) => await readFile(path, 'utf8'),
    } as never);
    const handler = (built.verbs as Record<string, (invocation: VerbInvocation) => Promise<number>>)[verb]!;
    const code = await handler({ args, options });
    expect(code, err.join('\n')).toBe(0);
    return out.join('');
  };
  const approve = async () => {
    const review = (await client.call('GET /v1/plugins/added/:id/review', { params: { id: 'standup' } })) as {
      hash: string;
    };
    await client.call('POST /v1/plugins/added/:id/approve', { params: { id: 'standup' }, body: { hash: review.hash } });
  };
  return {
    home,
    folder,
    host,
    run,
    client,
    approve,
    asFerret: (yes: boolean) => {
      standing = yes ? ferretStanding('F123' as never) : ownerStandingWithPasskey();
    },
    withoutProof: () => {
      standing = ownerStanding();
    },
  };
}

test('added → approved → published → exported → installed on a second machine → approved → runs → updated → removed', async () => {
  const publisher = await machine();
  const recipient = await machine();
  await publisher.run('plugin new', ['standup'], { daemon: true, json: true });
  await publisher.approve();
  const registry = JSON.parse(await publisher.run('registry create', ['Team'], { json: true }));
  publisher.asFerret(true);
  const preview = (await publisher.client.call('POST /v1/registries/:id/items/preview', {
    params: { id: registry.id },
    body: { source: { kind: 'plugin', plugin: 'standup' } },
  })) as { digest: string };
  await expect(
    publisher.client.call('POST /v1/registries/:id/items', {
      params: { id: registry.id },
      body: { source: { kind: 'plugin', plugin: 'standup' }, digest: preview.digest },
    }),
  ).rejects.toThrow('403');
  publisher.asFerret(false);
  publisher.withoutProof();
  await expect(publisher.run('registry add', ['Team'], { plugin: 'standup', yes: true, json: true })).rejects.toThrow();
  publisher.asFerret(false);
  const first = JSON.parse(await publisher.run('registry add', ['Team'], { plugin: 'standup', yes: true, json: true }));
  publisher.withoutProof();
  await expect(
    publisher.client.call('POST /v1/registries/:id/export', { params: { id: registry.id }, body: {} }),
  ).rejects.toThrow('403');
  publisher.asFerret(false);
  const file1 = join(publisher.folder, 'standup-v1.registry.json');
  await publisher.run('registry export', ['Team'], { yes: true, json: true, out: file1 });
  const frozenFirst = await readFile(file1, 'utf8');
  const installed = JSON.parse(
    await recipient.run('registry install', [file1], { machine: true, yes: true, json: true }),
  );
  const listing = JSON.parse(await recipient.run('plugin ls', [], { json: true }));
  expect(listing.plugins[0].state).toBe('pending-approval');
  expect(
    (
      await recipient.host.dispatch({
        method: 'GET',
        path: '/v1/standup/hello',
        query: queryFrom([]),
        headers: headersFrom({}),
        arrival: testArrival(owner()),
        text: async () => '',
      })
    ).status,
  ).toBe(404);
  await recipient.approve();
  expect(await recipient.client.call('GET /v1/standup/hello')).toEqual({ hello: 'world' });
  await expect(
    recipient.client.call('POST /v1/registries/:id/items/preview', {
      params: { id: JSON.parse(await recipient.run('registry create', ['Mine'], { json: true })).id },
      body: { source: { kind: 'plugin', plugin: 'standup' } },
    }),
  ).rejects.toThrow('You can only publish plugins you made');
  const folder = join(publisher.home, 'plugins/standup');
  const manifestText = await readFile(join(folder, 'manifest.ts'), 'utf8');
  await writeFile(join(folder, 'manifest.ts'), manifestText.replace("version: '0.1.0'", "version: '0.2.0'"));
  await writeFile(
    join(folder, 'daemon/index.ts'),
    "export default { routes: { 'GET /v1/standup/hello': () => ({ json: { hello: 'updated' } }) } };\n",
  );
  await expect(publisher.run('registry add', ['Team'], { plugin: 'standup', yes: true, json: true })).rejects.toThrow();
  await publisher.approve();
  const updated = JSON.parse(
    await publisher.run('registry add', ['Team'], { plugin: 'standup', yes: true, json: true }),
  );
  expect(updated.itemId).toBe(first.itemId);
  expect(updated.itemVersion).toBe(2);
  const file2 = join(publisher.folder, 'standup-v2.registry.json');
  await publisher.run('registry export', ['Team'], { yes: true, json: true, out: file2 });
  expect(await readFile(file1, 'utf8')).toBe(frozenFirst);
  const nextInstall = JSON.parse(
    await recipient.run('registry install', [file2], { machine: true, yes: true, json: true }),
  );
  expect(await recipient.client.call('GET /v1/standup/hello')).toEqual({ hello: 'world' });
  await recipient.approve();
  expect(await recipient.client.call('GET /v1/standup/hello')).toEqual({ hello: 'updated' });
  expect(nextInstall.install.provenance.itemId).toBe(installed.install.provenance.itemId);
  expect(nextInstall.install.provenance.version).toBe(2);
  await recipient.run('registry uninstall', [nextInstall.install.installId], { yes: true, json: true });
  expect(JSON.parse(await recipient.run('plugin ls', [], { json: true })).plugins).toEqual([]);
}, 120_000);
