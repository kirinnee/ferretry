/**
 * `proxies.yaml` over the REAL config service (what `fy config check` runs) and the real kernel secrets: a good file is
 * in effect, a bad one says why and the last good one stays, a loosening edit is held and not served, and the port hands
 * out resolved entries whose secrets are masked everywhere but `reveal()`.
 */
import { describe, expect, test } from 'bun:test';
import { createConfigFiles } from '../../../../core/kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../../core/kernel/host/state/memory-fs.ts';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '../../../../core/kernel/testing/index.ts';
import type { Clock, ConfigFileDef, Log } from '@ferretry/kernel/contract';
import { PROXIES_CONFIG, ProxiesPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { workerApprovalRoutes } from '../../daemon/worker-approval.ts';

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
    username: \${secret:PROXY_US1_USER}
    password: \${secret:PROXY_US1_PASS}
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
  test('worker consent is held separately from the machine switch; confirmation grants only that device and removal applies immediately', async () => {
    const worker = `fy_device_id_${'w'.repeat(22)}`;
    const { service } = await files('pool:\n  us1:\n    url: http://proxy.example:8080\nmachine:\n  via: off\n');
    const grant = { worker, workerName: 'Mac mini', proxy: 'us1', signIn: { url: 'http://proxy.example:8080' } };
    const approval = JSON.stringify({ pool: { us1: grant.signIn }, machine: { via: 'off', workerApprovals: [grant] } });
    await service.write('proxies', PROXIES_CONFIG, undefined, approval);
    expect(service.port('proxies').file(PROXIES_CONFIG)?.machine.workerApprovals ?? []).toEqual([]);
    expect(service.held()).toHaveLength(1);
    expect(service.held()[0]?.sentences.join(' ')).toContain(worker);
    expect(service.held()[0]?.sentences.join(' ')).toContain('Let Mac mini');
    expect(service.held()[0]?.sentences.join(' ')).toContain('sign-in of us1');
    expect(await service.confirm(service.held()[0]!.id)).toBe(true);
    expect(service.port('proxies').file(PROXIES_CONFIG)?.machine.workerApprovals).toEqual([grant]);
    await service.write(
      'proxies',
      PROXIES_CONFIG,
      undefined,
      JSON.stringify({
        pool: { us1: grant.signIn },
        machine: { via: 'off', onDown: 'direct', workerApprovals: [grant] },
      }),
    );
    expect(service.held()).toHaveLength(1);
    const routes = workerApprovalRoutes(service.port('proxies'));
    await routes['DELETE /v1/proxies/workers/:worker']({ params: new Map([['worker', worker]]) } as never);
    expect(service.port('proxies').file(PROXIES_CONFIG)?.machine.workerApprovals).toEqual([]);
    expect(service.port('proxies').file(PROXIES_CONFIG)?.machine.onDown).toBe('stop');
    expect(service.held()).toHaveLength(1);
  });
  test('a good file is valid', async () => {
    const { service } = await files(GOOD);
    expect(service.port('proxies').fileState(PROXIES_CONFIG).state).not.toBe('invalid');
  });

  test('the unreleased device-only approval shape is refused, without conversion', async () => {
    const { service } = await files(`machine:\n  via: off\n  approvedWorkers: [fy_device_id_${'w'.repeat(22)}]\n`);
    expect(service.port('proxies').fileState(PROXIES_CONFIG).state).toBe('invalid');
    expect(service.port('proxies').file(PROXIES_CONFIG)).toBeUndefined();
  });

  test('a file naming a secret outside PROXY_, or going via a proxy that is not there, is invalid and says so', async () => {
    const { service } = await files(GOOD.replace('PROXY_US1_PASS', 'GITHUB_TOKEN'));
    const state = service.port('proxies').fileState(PROXIES_CONFIG);
    expect(state.state).toBe('invalid');
    expect(JSON.stringify(state)).toContain('PROXY_');
    const missing = await files(GOOD.replace('via: us1', 'via: nope'));
    expect(JSON.stringify(missing.service.port('proxies').fileState(PROXIES_CONFIG))).toContain('not in the pool');
  });

  test('a raw password in the file is refused', async () => {
    const { service } = await files(GOOD.replace('${secret:PROXY_US1_PASS}', 'hunter2hunter2'));
    expect(service.port('proxies').fileState(PROXIES_CONFIG).state).toBe('invalid');
  });
});

describe('the Proxies port', () => {
  const US1 = {
    url: 'http://proxy.example:8080',
    username: '${secret:PROXY_US1_USER}',
    password: '${secret:PROXY_US1_PASS}',
  };
  const VAULT = { PROXY_US1_USER: 'carol-the-user', PROXY_US1_PASS: 'proxy-pass-value-1' };
  async function world(config: object | undefined, vault: Record<string, string> = {}) {
    const host = await testHost({
      plugins: [daemon],
      ...(config === undefined ? {} : { config: { 'proxies.yaml': config } }),
      vault,
      fakes: { vault: new FakeVault() },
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
      { PROXY_US1_USER: 'carol-the-user' },
    );
    const [eu1, us1] = await api.pool();
    expect(eu1?.ok).toBe(true);
    expect(us1).toEqual({
      ok: false,
      unusable: {
        name: 'us1',
        scheme: 'http',
        url: 'http://proxy.example:8080',
        secret: 'PROXY_US1_PASS',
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
