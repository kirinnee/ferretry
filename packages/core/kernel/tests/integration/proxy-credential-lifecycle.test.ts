import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { AsksPortV2 } from '../../../asks/contract/v2/index.ts';
import { StubAsksV2 } from '../../../asks/contract/testing/v2.ts';
import { GatePort, DEFAULT_GATE_CONFIG } from '../../../gate/contract/index.ts';
import {
  FakeGate,
  StandInAdmission,
  ownerStanding,
  ferretStanding,
  deviceStanding,
} from '../../../gate/contract/testing/index.ts';
import type { VaultApi } from '../../../vault/contract/index.ts';
import type { CallStanding, FerretId } from '../../contract/index.ts';
import { AdmissionPort } from '../../contract/bound.ts';
import { bootHost, type RunningHost } from '../../host/host.ts';
import { realAdapters } from '../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../manifest/index.ts';
import { daemonImplementations } from '../../src/generated/plugins.ts';
import { request } from '../unit/host/fixtures.ts';

const USER = 'PROXY_POOL_US1_USER',
  PASS = 'PROXY_POOL_US1_PASS';
const ENTRY = {
  url: 'http://proxy.example:8080',
  username: '${secret:PROXY_POOL_US1_USER}',
  password: '${secret:PROXY_POOL_US1_PASS}',
};
const TEXT =
  'pool:\n  us1:\n    url: http://proxy.example:8080\n    username: ${secret:PROXY_POOL_US1_USER}\n    password: ${secret:PROXY_POOL_US1_PASS}\n';
const homes: string[] = [],
  hosts: RunningHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
const registered = (id: string) => {
  const half = daemonImplementations.find(one => one.manifest.id === id);
  if (half?.build === undefined) throw Error('No registered ' + id);
  return { ...half, build: half.build };
};

/** Real bootHost + realAdapters: no injected ConfigPort, activation helper, state service or Vault fake. */
async function world() {
  const parent = await mkdtemp(`${tmpdir()}/fy-proxy-owner-`);
  homes.push(parent);
  const home = parent + '/home';
  let standing: CallStanding = ownerStanding(),
    api: VaultApi | undefined;
  const admission = Object.assign(
    new StandInAdmission(
      () => standing,
      () => ({
        ...DEFAULT_GATE_CONFIG,
        security: { ...DEFAULT_GATE_CONFIG.security, stepUpOnActions: true },
        grants: {
          ...DEFAULT_GATE_CONFIG.grants,
          secrets: { use: true, configure: true },
          fleet: { use: true, configure: true },
        },
      }),
    ),
    { judgeConfigAccess: () => ({ allowed: true as const, mayLoosen: true }) },
  );
  const base = { version: '5.0.0', api: 5, core: true, kinds: [] } as const;
  const gate = implementDaemon(
    definePlugin({ ...base, id: 'gate', title: 'Gate', provides: { gate: GatePort, admission: AdmissionPort } }),
    { build: () => ({ provides: { gate: new FakeGate(), admission } }) },
  );
  const asks = implementDaemon(definePlugin({ ...base, id: 'asks', title: 'Asks', provides: { asks: AsksPortV2 } }), {
    build: () => ({ provides: { asks: new StubAsksV2() } }),
  });
  const proxy = registered('proxies');
  const instrumented = implementDaemon(proxy.manifest, {
    build: ctx => {
      api = (ctx.needs as { vault: VaultApi }).vault;
      return proxy.build(ctx);
    },
  });
  const boot = await bootHost({
    home,
    version: '5.0.0',
    implementations: [gate, asks, registered('vault'), instrumented],
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
  });
  if (boot.kind !== 'running') throw Error(boot.sentence);
  const host = boot.host;
  hosts.push(host);
  expect(host.plugins.get('vault')?.status).toBe('serving');
  expect(host.plugins.get('proxies')?.status).toBe('serving');
  const call = async (method: string, path: string, body?: unknown) =>
    await host.dispatch(request(method, path, body === undefined ? {} : { body: JSON.stringify(body) }));
  const write = await call('PUT', '/v1/config/file', { path: 'proxies.yaml', text: TEXT });
  expect(write.status).toBe(200);
  // Bind to the etag returned by the real config writer.
  const binding = {
    revision: JSON.parse(write.body).etag,
    entry: ENTRY,
    request: '00000000-0000-4000-8000-000000000001',
  };
  const file = async (body: object = {}) =>
    await call('POST', '/v1/proxies/us1/sign-in', {
      username: 'synthetic-user',
      password: 'synthetic-pass',
      ...binding,
      ...body,
    });
  const names = async () =>
    JSON.parse((await call('GET', '/v1/secrets')).body)
      .secrets.map((one: { name: string }) => one.name)
      .sort();
  return {
    host,
    api: api!,
    call,
    file,
    names,
    binding,
    as: (next: CallStanding) => {
      standing = next;
    },
  };
}

test('production boot filing is exact-bound, create-only, value-free on retry, and offers no plugin cleanup/oracle', async () => {
  const w = await world();
  expect(w.api.takeBackNew).toBeUndefined();
  expect(w.api.filedSame).toBeUndefined();
  await expect(w.api.remove(USER)).rejects.toThrow();
  await expect(w.api.put(USER, 'replacement')).rejects.toThrow();
  expect((await w.file({ revision: 'stale' })).status).toBe(409);
  expect((await w.file()).status).toBe(200);
  expect((await w.file({ username: 'different', password: 'different' })).status).toBe(200);
  expect(await w.names()).toEqual([PASS, USER]);
  expect((await w.call('POST', '/v1/secrets', { name: USER, value: 'owner-rotation' })).status).toBe(200);
  expect((await w.file()).status).toBe(409);
});

test('pool removal retains credentials; owner route alone deletes them, including an explicitly warned mark', async () => {
  const w = await world();
  expect((await w.file()).status).toBe(200);
  expect((await w.call('PUT', `/v1/secrets/${USER}/every-terminal`)).status).toBe(200);
  expect((await w.call('PUT', '/v1/config/file', { path: 'proxies.yaml', text: 'pool: {}\n' })).status).toBe(200);
  expect(await w.names()).toEqual([PASS, USER]);
  const listing = JSON.parse((await w.call('GET', '/v1/secrets')).body);
  expect(listing.secrets.find((one: { name: string }) => one.name === USER).everyTerminal).toBe(true);
  w.as(ferretStanding('test-ferret' as FerretId));
  expect((await w.call('DELETE', `/v1/secrets/${USER}`)).status).toBe(403);
  w.as(deviceStanding('phone', undefined, false));
  expect((await w.call('DELETE', `/v1/secrets/${USER}`)).status).toBe(403);
  w.as(deviceStanding('phone', { ...DEFAULT_GATE_CONFIG.grants, secrets: { use: true, configure: false } }, true));
  expect((await w.call('DELETE', `/v1/secrets/${USER}`)).status).toBe(403);
  w.as(ownerStanding());
  expect(await w.names()).toEqual([PASS, USER]);
  for (const name of [USER, PASS]) expect((await w.call('DELETE', `/v1/secrets/${name}`)).status).toBe(200);
  expect(await w.names()).toEqual([]);
});
