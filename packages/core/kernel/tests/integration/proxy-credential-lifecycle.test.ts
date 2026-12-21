import { afterEach, expect, test } from 'bun:test';
import { StubAsksV2 } from '../../../asks/contract/testing/v2.ts';
import { FakeGate } from '../../../gate/contract/testing/index.ts';
import {
  EveryTerminalFile,
  MintsFile,
  type SecretName,
  type VaultApi,
  VaultPort,
} from '../../../vault/contract/index.ts';
import { implementDaemon } from '../../manifest/index.ts';
import { type TestHost, testHost } from '../../testing/index.ts';
import type { Clock, ConfigDef, ConfigFileDef, Log } from '../../contract/index.ts';
import { createConfigFiles } from '../../host/config/service.ts';
import { createMemoryHostFs } from '../../host/state/memory-fs.ts';
import { daemonImplementations } from '../../src/generated/plugins.ts';
import { PROXIES_CONFIG, PROXIES_FILED, type ProxySignInBinding } from '../../../../plugins/proxies/contract/index.ts';

const USER = 'PROXY_POOL_US1_USER' as SecretName;
const PASS = 'PROXY_POOL_US1_PASS' as SecretName;
const ENTRY = {
  url: 'http://proxy.example:8080',
  username: '${secret:PROXY_POOL_US1_USER}',
  password: '${secret:PROXY_POOL_US1_PASS}',
};
const TEXT =
  'pool:\n  us1:\n    url: http://proxy.example:8080\n    username: ${secret:PROXY_POOL_US1_USER}\n    password: ${secret:PROXY_POOL_US1_PASS}\n';
const quiet: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});
const registered = (id: string) => {
  const half = daemonImplementations.find(one => one.manifest.id === id);
  if (half?.build === undefined) throw new Error(`No registered ${id} daemon`);
  return { manifest: half.manifest, build: half.build };
};

/** Production halves through their generated composition registry; real Vault and real config service. */
async function world() {
  let beforeMint: (() => Promise<void>) | undefined;
  let failMintWrite = false;
  const browserConfig = registered('browsers').manifest.data!.config!.find(
    (def: ConfigDef) => 'file' in def && def.file === 'browsers.yaml',
  ) as ConfigFileDef<unknown>;
  const service = createConfigFiles({
    home: '/home/proxy-test',
    fs: createMemoryHostFs(),
    clock: { nowMs: () => 1_000, after: () => () => {}, every: () => () => {} } as Pick<
      Clock,
      'nowMs' | 'after' | 'every'
    >,
    log: quiet,
    binary: 'fy',
    defs: [
      { plugin: 'proxies', def: PROXIES_CONFIG as ConfigFileDef<unknown> },
      { plugin: 'browsers', def: browserConfig },
    ],
  });
  await service.write('proxies', PROXIES_CONFIG, undefined, TEXT, { confirmedLoosening: true });
  const config = service.port('proxies');
  const vault = registered('vault');
  const instrumentedVault = implementDaemon(vault.manifest, {
    build: ctx =>
      vault.build({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          ...{ vaultCleanup: service.vaultCleanup },
          state: {
            ...ctx.kernel.state,
            update: async (def, change, name) => {
              if (def === MintsFile && failMintWrite) return { ok: false, error: { kind: 'damaged' } } as never;
              return await ctx.kernel.state.update(def, change, name);
            },
            read: async (def, name) => {
              const result = await ctx.kernel.state.read(def, name);
              if (def === MintsFile && beforeMint !== undefined) await beforeMint();
              return result;
            },
          },
        },
      }),
  });
  const proxies = registered('proxies');
  let api: VaultApi | undefined;
  let settle: (() => Promise<void>) | undefined;
  const instrumentedProxies = implementDaemon(proxies.manifest, {
    build: ctx => {
      api = (ctx.needs as { readonly vault: VaultApi }).vault;
      const proxyContext = { ...ctx, kernel: { ...ctx.kernel, config } };
      const built = proxies.build(proxyContext);
      settle = async () => {
        await built.beforeListen?.(proxyContext);
      };
      return built;
    },
  });
  const host = await testHost({
    plugins: [instrumentedVault, instrumentedProxies],
    fakes: { asks: new StubAsksV2(), gate: new FakeGate() },
  });
  hosts.push(host);
  if (api === undefined || settle === undefined) throw new Error('Proxy lifecycle not built');
  const core = host.provided(VaultPort);
  const binding: ProxySignInBinding = {
    revision: await config.etag(PROXIES_CONFIG),
    entry: ENTRY,
    request: '00000000-0000-4000-8000-000000000001',
  };
  const file = async (username: string, password: string, target = binding) =>
    await host.request('POST', '/v1/proxies/us1/sign-in', {
      body: { username, password, ...target },
    });
  const names = async () => (await core.names()).map(one => String(one.name)).sort();
  const remove = () => service.write('proxies', PROXIES_CONFIG, undefined, 'pool: {}\n', { confirmedLoosening: true });
  return {
    host,
    service,
    config,
    state: host.state('proxies').port([PROXIES_FILED]),
    api,
    core,
    file,
    settle,
    binding,
    names,
    remove,
    browserReferences: () =>
      service.write(
        'browsers',
        browserConfig,
        undefined,
        `proxy:\n  url: http://browser.example:8080\n  username: ${ENTRY.username}\n  password: ${ENTRY.password}\n`,
        { confirmedLoosening: true },
      ),
    failMintWrite: (fail: boolean) => {
      failMintWrite = fail;
    },
    pauseMint: (pause?: () => Promise<void>) => {
      beforeMint = pause;
    },
  };
}

test('real Vault take-back preserves an owner rotation after the mint was verified but before deletion', async () => {
  // Arrange
  const w = await world();
  expect((await w.file('owner-user', 'owner-pass')).status).toBe(200);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  w.pauseMint(async () => {
    w.pauseMint();
    entered.resolve();
    await release.promise;
  });
  // Act
  const taking = w.remove().then(() => w.settle());
  await entered.promise;
  await w.core.put(PASS, 'rotated-owner-value');
  release.resolve();
  await taking;
  // Assert
  expect(await w.names()).toEqual([PASS]);
});

test('other effective browser-proxy references retain the pair through pool removal', async () => {
  const w = await world();
  expect((await w.file('owner-user', 'owner-pass')).status).toBe(200);
  expect((await w.browserReferences()).kind).toBe('applied');
  await w.remove();
  await w.settle();
  expect(await w.names()).toEqual([PASS, USER]);
  const tracked = await w.state.read(PROXIES_FILED);
  expect(tracked.ok && tracked.value?.names).toEqual([PASS, USER]);
});

test('an every-terminal mark survives automatic take-back, then unmark allows the next sweep', async () => {
  const w = await world();
  expect((await w.file('owner-user', 'owner-pass')).status).toBe(200);
  for (const name of [USER, PASS])
    expect((await w.host.request('PUT', `/v1/secrets/${name}/every-terminal`)).status).toBe(200);
  await w.remove();
  await w.settle();
  expect(await w.names()).toEqual([PASS, USER]);
  const marks = await w.host.state('vault').port([EveryTerminalFile]).read(EveryTerminalFile);
  expect(marks.ok && marks.value?.names).toEqual([PASS, USER]);
  const tracked = await w.state.read(PROXIES_FILED);
  expect(tracked.ok && tracked.value?.names).toEqual([PASS, USER]);
  for (const name of [USER, PASS])
    expect((await w.host.request('DELETE', `/v1/secrets/${name}/every-terminal`)).status).toBe(200);
  await w.settle();
  expect(await w.names()).toEqual([]);
});

test('a failed mint-record write cannot strand a committed create or block a fresh finish', async () => {
  const w = await world();
  w.failMintWrite(true);
  expect((await w.file('owner-user', 'owner-pass')).status).toBe(503);
  expect(await w.names()).toEqual([]);
  w.failMintWrite(false);
  expect((await w.file('fresh-user', 'fresh-pass')).status).toBe(200);
  await w.remove();
  await w.settle();
  expect(await w.names()).toEqual([]);
});

test('real config activation cannot bring references back into effect while real Vault take-back is pending', async () => {
  // Arrange
  const w = await world();
  await w.file('owner-user', 'owner-pass');
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  w.pauseMint(async () => {
    w.pauseMint();
    entered.resolve();
    await release.promise;
  });
  // Act
  const taking = w.remove().then(() => w.settle());
  await entered.promise;
  let activated = false;
  const adding = w.service
    .write('proxies', PROXIES_CONFIG, undefined, TEXT, { confirmedLoosening: true })
    .then(result => {
      activated = true;
      return result;
    });
  // All unblocked memory-filesystem promises finish before the next event-loop turn; no wall-clock delay.
  await new Promise<void>(resolve => setImmediate(resolve));
  try {
    expect(activated).toBe(false);
    expect(w.config.file(PROXIES_CONFIG)?.pool).toEqual({});
    expect(await w.names()).toEqual([PASS, USER]);
  } finally {
    release.resolve();
    await taking;
    await adding;
  }
  // Assert: a proxy already back in effect is kept by the next sweep.
  const binding = {
    ...w.binding,
    revision: await w.config.etag(PROXIES_CONFIG),
    request: '00000000-0000-4000-8000-000000000002',
  };
  expect((await w.file('fresh-user', 'fresh-pass', binding)).status).toBe(200);
  await w.settle();
  expect(await w.names()).toEqual([PASS, USER]);
});

test('a real Vault rollback failure stays tracked through removal and retry', async () => {
  // Arrange
  const w = await world();
  await w.core.put(PASS, 'preexisting-owner-value');
  const take = w.api.takeBackNew;
  if (take === undefined) throw new Error('Vault has no conditional take-back');
  w.api.takeBackNew = async () => {
    throw new Error('unavailable');
  };
  // Act
  expect((await w.file('owner-user', 'owner-pass')).status).toBe(409);
  const tracked = await w.state.read(PROXIES_FILED);
  expect(tracked.ok && tracked.value?.names).toContain(USER);
  w.api.takeBackNew = take;
  await w.remove();
  await w.settle();
  // Assert
  expect(await w.names()).toEqual([PASS]);
  const final = await w.state.read(PROXIES_FILED);
  expect(final.ok && final.value?.names).toEqual([]);
});

test('the daemon binds filing to the exact approved revision and entry, including a reused name', async () => {
  // Arrange
  const w = await world();
  await w.service.write('proxies', PROXIES_CONFIG, undefined, TEXT.replace('proxy.example', 'replacement.example'), {
    confirmedLoosening: true,
  });
  // Act + Assert
  expect((await w.file('held-user', 'held-pass')).status).toBe(409);
  expect(await w.names()).toEqual([]);
  expect(
    (await w.file('held-user', 'held-pass', { ...w.binding, revision: await w.config.etag(PROXIES_CONFIG) })).status,
  ).toBe(409);
  const entry = w.config.file(PROXIES_CONFIG)!.pool.us1!;
  expect(
    (await w.file('fresh-user', 'fresh-pass', { ...w.binding, entry, revision: await w.config.etag(PROXIES_CONFIG) }))
      .status,
  ).toBe(200);
});

test('an unreadable mint ledger keeps cleanup names for a later removal sweep', async () => {
  // Arrange
  const w = await world();
  expect((await w.file('owner-user', 'owner-pass')).status).toBe(200);
  w.pauseMint(async () => {
    throw new Error('mint ledger unavailable');
  });
  // Act
  await w.remove();
  await w.settle();
  // Assert
  const tracked = await w.state.read(PROXIES_FILED);
  expect(tracked.ok && tracked.value?.names).toEqual([PASS, USER]);
  expect(await w.names()).toEqual([PASS, USER]);
  w.pauseMint();
  await w.settle();
  expect(await w.names()).toEqual([]);
});

test('rollback conservatively keeps a create referenced by its own effective pool until removal', async () => {
  const w = await world();
  await w.core.put(PASS, 'owner-value');
  expect((await w.file('new-user', 'new-pass')).status).toBe(409);
  expect(await w.names()).toEqual([PASS, USER]);
  const tracked = await w.state.read(PROXIES_FILED);
  expect(tracked.ok && tracked.value?.names).toContain(USER);
  await w.remove();
  await w.settle();
  expect(await w.names()).toEqual([PASS]);
});
