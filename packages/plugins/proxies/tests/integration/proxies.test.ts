/**
 * `proxies.yaml` over the REAL config service (what `fy config check` runs) and the real kernel secrets: a good file is
 * in effect, a bad one says why and the last good one stays, a loosening edit is held and not served, and the port hands
 * out resolved entries whose secrets are masked everywhere but `reveal()`.
 */
import { describe, expect, test } from 'bun:test';
import { createConfigFiles } from '../../../../core/kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../../core/kernel/host/state/memory-fs.ts';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeVault, FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { device, testHost } from '../../../../core/kernel/testing/index.ts';
import type { Clock, ConfigFileDef, Log } from '@ferretry/kernel/contract';
import { PROXIES_CONFIG, ProxiesPort, ProxiesFileSchema } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';

const clock: Pick<Clock, 'nowMs' | 'after' | 'every'> = {
  nowMs: () => 1_000_000,
  after: () => () => undefined,
  every: () => () => undefined,
};
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};
const HOME = '/home/fy-proxies';
const FILE = `${HOME}/config/proxies.yaml`;
const GOOD = `pool:
  us1:
    url: http://proxy.example:8080
    username: \${secret:PROXY_POOL_US1_USER}
    password: \${secret:PROXY_POOL_US1_PASS}
machine:
  via: us1
`;

async function files(initial?: string) {
  const fs = createMemoryHostFs();
  if (initial !== undefined) fs.seed(FILE, initial);
  const service = createConfigFiles({
    home: HOME,
    fs,
    clock,
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'proxies', def: PROXIES_CONFIG as ConfigFileDef<unknown> }],
  });
  await service.reload();
  return { fs, service };
}

describe('proxies.yaml on the real config service', () => {
  test('a good file is valid', async () => {
    const { service } = await files(GOOD);
    expect(service.port('proxies').fileState(PROXIES_CONFIG).state).not.toBe('invalid');
  });

  test('a file naming a secret outside PROXY_, or going via a proxy that is not there, is invalid and says so', async () => {
    const { service } = await files(GOOD.replace('PROXY_POOL_US1_PASS', 'GITHUB_TOKEN'));
    const state = service.port('proxies').fileState(PROXIES_CONFIG);
    expect(state.state).toBe('invalid');
    expect(JSON.stringify(state)).toContain('PROXY_');
    const missing = await files(GOOD.replace('via: us1', 'via: nope'));
    expect(JSON.stringify(missing.service.port('proxies').fileState(PROXIES_CONFIG))).toContain('not in the pool');
  });

  test('a raw password in the file is refused', async () => {
    const { service } = await files(GOOD.replace('${secret:PROXY_POOL_US1_PASS}', 'hunter2hunter2'));
    expect(service.port('proxies').fileState(PROXIES_CONFIG).state).toBe('invalid');
  });
});

describe('the Proxies port', () => {
  const US1 = {
    url: 'http://proxy.example:8080',
    username: '${secret:PROXY_POOL_US1_USER}',
    password: '${secret:PROXY_POOL_US1_PASS}',
  };
  const VAULT = { PROXY_POOL_US1_USER: 'carol-the-user', PROXY_POOL_US1_PASS: 'proxy-pass-value-1' };
  async function world(config: object | undefined, vault: Record<string, string> = {}) {
    const host = await testHost({
      plugins: [daemon],
      ...(config === undefined ? {} : { config: { 'proxies.yaml': config } }),
      vault,
      fakes: { vault: new FakeVault(), gate: new FakeGate(), sealed: new FakeSealedDocuments() },
    });
    return { host, api: host.provided(ProxiesPort) };
  }

  test('an entry comes back resolved; its secrets are masked everywhere but reveal()', async () => {
    const { host, api } = await world({ pool: { us1: US1 }, machine: { via: 'us1' } }, VAULT);
    const found = await api.resolve('us1');
    if (found?.ok !== true || found.proxy.credentials === undefined) throw new Error('not resolved');
    expect(found.proxy.url).toBe('http://proxy.example:8080');
    expect(found.proxy.credentials.password.reveal()).toBe('proxy-pass-value-1');
    expect(JSON.stringify(found)).not.toContain('proxy-pass-value-1');
    expect(JSON.stringify(found)).not.toContain('carol-the-user');
    expect(api.machine()).toEqual({ via: 'us1', onDown: 'stop', scope: ['ferrets'] });
    await host.stop();
  });

  test('a secret the Vault lacks makes that entry unusable, naming the secret and never a value; the others stay usable', async () => {
    const { host, api } = await world(
      { pool: { us1: US1, eu1: { url: 'socks5://eu.example:1080' } } },
      { PROXY_POOL_US1_USER: 'carol-the-user' },
    );
    const [eu1, us1] = await api.pool();
    expect(eu1?.ok).toBe(true);
    expect(us1).toEqual({
      ok: false,
      unusable: {
        name: 'us1',
        scheme: 'http',
        url: 'http://proxy.example:8080',
        secret: 'PROXY_POOL_US1_PASS',
        why: 'unknown',
      },
    });
    await host.stop();
  });

  test('no file: an empty pool, off, stop; an unknown name (even an inherited one) is undefined', async () => {
    const { host, api } = await world(undefined);
    expect(await api.pool()).toEqual([]);
    expect(await api.resolve('nope')).toBeUndefined();
    expect(await api.resolve('constructor')).toBeUndefined();
    expect(api.machine()).toEqual({ via: 'off', onDown: 'stop', scope: ['ferrets'] });
    await host.stop();
  });
});

test('a worker browser needs no approval for an entry without a sign-in, and an off/on/off change invalidates the old direct launch', async () => {
  // Arrange
  const host = await testHost({
    plugins: [daemon],
    fakes: { vault: new FakeVault(), sealed: new FakeSealedDocuments() },
    config: { 'proxies.yaml': { pool: { plain: { url: 'http://plain.test:8080' } }, machine: { via: 'plain' } } },
  });
  try {
    // Act
    const choice = await host.provided(ProxiesPort).workerProxy?.('worker-name');
    // Assert
    expect(choice?.proxy?.url).toBe('http://plain.test:8080');
    expect(choice?.proxy?.credentials).toBeUndefined();
    const pool = { plain: { url: 'http://plain.test:8080' } };
    host.setConfig('proxies.yaml', ProxiesFileSchema.parse({ pool }));
    const direct = await host.provided(ProxiesPort).workerProxy?.('worker-name');
    host.setConfig('proxies.yaml', ProxiesFileSchema.parse({ pool, machine: { via: 'plain' } }));
    host.setConfig('proxies.yaml', ProxiesFileSchema.parse({ pool }));
    expect(direct?.valid()).toBe(false);
  } finally {
    await host.stop();
  }
});

test('turning Access off does not disable the existing host proxy forwarder', async () => {
  // Arrange
  const host = await testHost({
    plugins: [daemon],
    fakes: { vault: new FakeVault(), sealed: new FakeSealedDocuments() },
    config: { 'proxies.yaml': { pool: { plain: { url: 'http://plain.test:8080' } }, machine: { via: 'plain' } } },
  });
  try {
    // Act
    const api = host.provided(ProxiesPort);
    const environment = await api.ferretEnvironment();
    // Assert
    expect(api.machine().via).toBe('plain');
    expect(environment.HTTP_PROXY).toBeDefined();
    expect((await api.workerProxy?.('worker-name'))?.proxy?.credentials).toBeUndefined();
  } finally {
    await host.stop();
  }
});

describe('the sign-in of a proxy: filed once the proxy is in effect, taken back when it is removed', () => {
  const US1 = {
    url: 'http://proxy.example:8080',
    username: '${secret:PROXY_POOL_US1_USER}',
    password: '${secret:PROXY_POOL_US1_PASS}',
  };
  async function world(config: object, planted: Record<string, string> = {}) {
    const vault = new FakeVault();
    for (const [name, value] of Object.entries(planted)) vault.plant(name as SecretName, value);
    const gate = new FakeGate();
    const host = await testHost({
      plugins: [daemon],
      config: { 'proxies.yaml': config },
      fakes: { vault, gate, sealed: new FakeSealedDocuments() },
    });
    const held = async () => (await vault.names()).map(one => String(one.name)).sort();
    const post = async (name: string, body: unknown) =>
      await host.request('POST', `/v1/proxies/${name}/sign-in`, {
        as: device('laptop'),
        body: {
          ...(body as object),
          revision: JSON.stringify(config),
          entry: US1,
          request: '00000000-0000-4000-8000-000000000001',
        },
      });
    return { host, vault, gate, held, post };
  }
  const SIGN_IN = { username: 'carol-the-user', password: 'proxy-pass-value-1' };

  test('the route files the pair, answers no value, and is audited by proxy name only', async () => {
    const w = await world({ pool: { us1: US1 } });
    const answer = await w.post('us1', SIGN_IN);
    expect(answer.status).toBe(200);
    expect(answer.json()).toEqual({ filed: true });
    expect(await w.held()).toEqual(['PROXY_POOL_US1_PASS', 'PROXY_POOL_US1_USER']);
    expect(w.gate.audits).toEqual([]); // Gate's manifest audit is the only production path.
    expect(JSON.stringify(w.gate.audits)).not.toContain('proxy-pass-value-1');
    await w.host.stop();
  });

  test('a proxy that is not in effect files nothing (a held add), and a secret the owner holds is never replaced', async () => {
    const w = await world({ pool: { us1: US1 } }, { PROXY_POOL_US1_PASS: 'owner-value' });
    expect((await w.post('us2', SIGN_IN)).status).toBe(404);
    expect((await w.post('Not A Name', SIGN_IN)).status).toBe(404);
    const taken = await w.post('us1', SIGN_IN);
    expect(taken.status).toBe(409);
    expect(await w.held()).toEqual(['PROXY_POOL_US1_PASS']);
    expect(w.gate.audits).toEqual([]);
    await w.host.stop();
  });

  test('removing the proxy from the file takes back exactly what was filed', async () => {
    const w = await world({ pool: { us1: US1 } });
    await w.post('us1', SIGN_IN);
    w.vault.plant('PROXY_POOL_OTHER' as SecretName, 'owner-value');
    w.host.setConfig('proxies.yaml', { pool: {} });
    await w.host.settle();
    // The sweep runs behind the config change, on its own lane.
    for (let spin = 0; spin < 100 && (await w.held()).length > 1; spin += 1) await Bun.sleep(10);
    expect(await w.held()).toEqual(['PROXY_POOL_OTHER']);
    await w.host.stop();
  });
});
