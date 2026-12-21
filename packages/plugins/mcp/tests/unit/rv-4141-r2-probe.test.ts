import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import {
  EMPTY_MCP_SIGN_IN_ASKS,
  MCP_WRAPPER_SWEEP_MS,
  mcpOAuthSecretNames,
  type McpItem,
  type McpSignInAsksFile,
} from '../../contract/index.ts';
import { signInAsksFeature } from '../../daemon/features/sign-in-asks/index.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';
import { grantsToEnd } from '../../daemon/lib/wrapper/sweep.ts';
import { PWA_REDIRECT, world } from './oauth/support.ts';

const URL = 'http://127.0.0.1:4100/mcp';
const FIRST = 'https://first.example.test/mcp';
const access = mcpOAuthSecretNames('linear', URL).access;
const firstAccess = mcpOAuthSecretNames('first', FIRST).access;
const spec = { ferret: ferretId('f1'), harness: 'claude-code' } as never;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function asksMachine() {
  const store = new StubAsksV2Store();
  let file: McpSignInAsksFile = EMPTY_MCP_SIGN_IN_ASKS;
  let failWrite = false;
  let desired = async () =>
    [
      { server: 'linear', generation: 'unsigned', reason: 'no-token' as const },
    ] as readonly import('../../daemon/lib/sign-in-asks/service.ts').SignInNeed[];
  const state = {
    read: async () => ({ ok: true, value: file }),
    write: async (_definition: unknown, next: McpSignInAsksFile) => {
      if (failWrite) throw new Error('ledger is unwritable');
      file = next;
    },
  };
  const boot = () =>
    signInAsksFeature({
      kernel: { clock: { nowMs: () => 1000 }, log: { warn: () => undefined }, state } as never,
      asks: () => store.view('mcp'),
      desired: () => desired(),
      nameOf: server => server,
    });
  return {
    boot,
    use: (w: ReturnType<typeof world>) => {
      desired = () => w.service.signInNeeds(new Set(['linear']));
    },
    store,
    failWrites: (value: boolean) => {
      failWrite = value;
    },
    open: () => [...store.asks.values()].filter(ask => ask.full.state === 'open').map(ask => String(ask.full.id)),
  };
}

async function signIn(w: ReturnType<typeof world>) {
  const flow = await w.service.start('linear', { redirectUri: PWA_REDIRECT });
  await w.service.complete(flow.flowId, { callback: await w.provider.approve(flow.authorizeUrl) });
}

test('flipping off during a sweep must preserve the running launch grant', async () => {
  let off = false;
  const insideLayerRead = Promise.withResolvers<void>();
  const finishLayerRead = Promise.withResolvers<void>();
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () => new Map<string, McpItem>([['linear', { url: URL, auth: 'oauth' }]]),
    held: async () => new Set([access]),
    renewal: { refreshForLaunch: async () => undefined },
    layered: async () => {
      insideLayerRead.resolve();
      await finishLayerRead.promise;
      return new Set(['linear']);
    },
    mcpFormat: () => 'json',
    wrappers: { endpoint: async () => undefined },
    wrappersEnabled: () => !off,
  });
  const read = launch.wrappedServers(spec);
  await insideLayerRead.promise;
  off = true;
  finishLayerRead.resolve();
  const bound = await read;
  const toEnd = grantsToEnd({
    grants: [{ server: 'linear', ferret: 'f1', version: 1, grantedAt: 0 }],
    now: 2 * MCP_WRAPPER_SWEEP_MS,
    running: new Set(['f1']),
    bound: new Map(bound === undefined ? [] : [['f1', bound]]),
  });
  expect(toEnd).toEqual([]);
});

test('a launch paused after sampling missing access must not ask after successful sign-in', async () => {
  const m = asksMachine();
  const asks = m.boot();
  const w = world({}, undefined, undefined, asks.refused, asks.signedIn);
  m.use(w);
  const insideWrapper = Promise.withResolvers<void>();
  const finishWrapper = Promise.withResolvers<void>();
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () =>
      new Map<string, McpItem>([
        ['first', { url: FIRST, auth: 'oauth' }],
        ['linear', { url: URL, auth: 'oauth' }],
      ]),
    held: async () => new Set([firstAccess, ...(await w.secrets.list()).map(secret => secret.name)]),
    renewal: w.service,
    layered: async () => new Set(['first', 'linear']),
    mcpFormat: () => 'json',
    signIn: asks,
    wrappers: {
      endpoint: async () => {
        insideWrapper.resolve();
        await finishWrapper.promise;
        return 'http://127.0.0.1:41000/w/x';
      },
    },
  });
  const start = launch.parts(spec);
  await insideWrapper.promise;
  await signIn(w);
  await settle();
  expect(await w.service.signInNeeds(new Set(['linear']))).toEqual([]);
  finishWrapper.resolve();
  await start;
  await settle();
  expect(m.open()).toEqual([]);
});

test('a later refusal cannot erase a successful sign-in whose withdrawal failed', async () => {
  const m = asksMachine();
  const asks = m.boot();
  asks.refused('linear');
  await asks.retry();
  expect(m.open()).toEqual(['A1']);
  const w = world({ expiresIn: 10 }, undefined, undefined, asks.refused, asks.signedIn);
  m.use(w);
  m.failWrites(true);
  await signIn(w);
  await settle();
  expect(await w.service.signInNeeds(new Set(['linear']))).toEqual([]);
  w.clock.at += 20_000;
  w.provider.refreshError = 'invalid_grant';
  await w.service.refreshForLaunch([access]);
  await settle();
  m.failWrites(false);
  const resumed = m.boot();
  const restarted = world({}, undefined, undefined, resumed.refused, resumed.signedIn);
  restarted.state.document = w.state.document;
  for (const [name, value] of w.secrets.entries) restarted.secrets.entries.set(name, value);
  for (const [name, value] of w.internal.entries) restarted.internal.entries.set(name, value);
  m.use(restarted);
  await resumed.retry();
  expect(m.open()).toEqual(['A2']);
});

test('gateway off omits signed-in repository servers for ACP', async () => {
  const subject = 'grafana..0123456789ab';
  const repoAccess = mcpOAuthSecretNames(subject, FIRST).access;
  const held = new Set([repoAccess]);
  const [declaration] = claudeServers({ mcpServers: { grafana: { type: 'http', url: FIRST } } }).servers;
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () => new Map(),
    held: async () => held,
    renewal: { refreshForLaunch: async () => undefined },
    layered: async () => new Set(),
    mcpFormat: () => undefined,
    mcpAcp: () => true,
    catalog: {
      live: async () =>
        ({
          items: new Map(),
          blocked: [],
          repo: [
            {
              name: 'grafana',
              subject,
              server: {
                repo: { name: 'infra', root: '/work/app' },
                file: '/work/app/.mcp.json',
                format: 'json',
                declaration,
                digest: 'd'.repeat(64),
              },
            },
          ],
        }) as never,
    },
    wrappers: { endpoint: async () => undefined },
    wrappersEnabled: () => false,
  });
  const parts = await launch.parts({ ferret: ferretId('f1'), harness: 'dsh' } as never);
  expect(parts.find(part => part.kind === 'mcp' && part.name === 'grafana')).toBeUndefined();
  held.clear();
  expect(
    (await launch.parts({ ferret: ferretId('f1'), harness: 'dsh' } as never)).find(
      part => part.kind === 'mcp' && part.name === 'grafana',
    ),
  ).toMatchObject({ kind: 'mcp', config: { url: FIRST } });
});

test('a failed post-commit helper write can be retried from the committed launch receipt', async () => {
  const clock = new FakeClock();
  let sweep = async () => {};
  let file: McpTokenBindingsFile = { format: 1, launches: {} };
  let failFirstWrite = true;
  const receipt: WrapperLaunch = { id: 'f1', subject: spec, launchId: 'a'.repeat(64), launchedAt: clock.nowMs() + 1 };
  let running: WrapperLaunch[] = [];
  const bindings = new TokenLaunchBindings({
    read: async () => file,
    write: async next => {
      if (failFirstWrite) {
        failFirstWrite = false;
        throw new Error('temporary state write failure');
      }
      file = next;
    },
  });
  const wrapping = wrappersFeature({
    kernel: {
      clock: { nowMs: () => clock.nowMs(), after: (delay: number, run: () => void) => clock.after(delay, run) },
      hosted: {},
      log: { warn: () => undefined },
      spawn: {},
      config: { file: () => undefined },
      lifecycle: { onStop: () => undefined },
      events: { publish: () => undefined },
      jobs: {
        add: (job: { run: () => Promise<void> }) => {
          sweep = () => job.run();
        },
      },
      state: { read: async () => ({ ok: true }), write: async () => undefined },
    } as never,
    oauth: {
      renewAhead: async () => undefined,
      signInRequired: async () => undefined,
      accessExpiry: async () => undefined,
    },
    vault: {} as never,
    launcher: new FakeLauncher(),
    execPath: '/bin/fyd',
    credential: () => 'b'.repeat(43),
    enabled: () => false,
    onCommitted: (ferret, attempt, launchId) => bindings.commit(ferret, attempt, launchId).catch(() => false),
  });
  wrapping.keep({
    running: async () => running,
    wrappedBy: async () => undefined,
    resolve: async () => undefined,
  });
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () => new Map<string, McpItem>([['linear', { url: URL, auth: 'oauth' }]]),
    held: async () => new Set([access]),
    renewal: { refreshForLaunch: async () => undefined },
    layered: async () => new Set(['linear']),
    mcpFormat: () => 'json',
    wrappers: wrapping.launch,
    wrappersEnabled: () => false,
    tokenBindings: {
      prepared: (ferret, found, attempt) => bindings.prepared(ferret, found, attempt),
      committed: subject => bindings.committed(subject.ferret, receipt.launchId),
    },
  });
  await launch.parts(spec);
  running = [receipt];
  await wrapping.committed('f1');
  expect(failFirstWrite).toBe(false);
  await sweep();
  expect((await launch.bindings(spec)).get(mcpOAuthSecretNames('linear', URL).variable)).toBe(access);
});

test('pending missing-token asks survive an Asks outage and restart without another launch', async () => {
  const store = new StubAsksV2Store();
  let available = false;
  let file = EMPTY_MCP_SIGN_IN_ASKS;
  const boot = () =>
    signInAsksFeature({
      kernel: {
        clock: { nowMs: () => 1000 },
        log: { warn: () => undefined },
        state: {
          read: async () => ({ ok: true, value: file }),
          write: async (_definition: unknown, next: McpSignInAsksFile) => {
            file = next;
          },
        },
      } as never,
      asks: () => (available ? store.view('mcp') : undefined),
      desired: async () => [{ server: 'linear', generation: 'unsigned', reason: 'no-token' }],
      nameOf: server => server,
    });
  const first = boot();
  first.leftOut('linear');
  first.leftOut('linear');
  first.leftOut('linear');
  await first.retry();
  expect(file.open).toEqual({});
  expect(store.asks.size).toBe(0);
  available = true;
  await boot().retry();
  expect(store.asks.size).toBe(1);
});

import { claudeServers } from '../../daemon/lib/inventory/declarations.ts';
import { wrappersFeature } from '../../daemon/features/wrappers/index.ts';
import { TokenLaunchBindings } from '../../daemon/lib/token-bindings.ts';
import { FakeClock, FakeLauncher } from '../support/wrapper-fakes.ts';
import type { WrapperLaunch } from '../../daemon/lib/wrapper/launch.ts';
import type { McpTokenBindingsFile } from '../../contract/index.ts';

test('a successful sign-in supersedes a pending refusal across restart', async () => {
  const m = asksMachine();
  const asks = m.boot();
  m.failWrites(true);
  const w = world({ expiresIn: 10 }, undefined, undefined, asks.refused, asks.signedIn);
  m.use(w);
  await signIn(w);
  w.clock.at += 20_000;
  w.provider.refreshError = 'invalid_grant';
  await w.service.refreshForLaunch([access]);
  await settle();
  expect(w.state.document.connections.linear?.needsSignIn).toBe(true);
  await signIn(w);
  await settle();
  m.failWrites(false);
  const resumed = m.boot();
  const restarted = world({}, undefined, undefined, resumed.refused, resumed.signedIn);
  restarted.state.document = w.state.document;
  for (const [name, value] of w.secrets.entries) restarted.secrets.entries.set(name, value);
  for (const [name, value] of w.internal.entries) restarted.internal.entries.set(name, value);
  m.use(restarted);
  await resumed.retry();
  expect(m.open()).toEqual([]);
  expect(m.store.asks.size).toBe(1); // The accepted old-generation raise was recovered and withdrawn.
});

test('a current sign-in generation, rather than the clock, determines the request key', async () => {
  const m = asksMachine();
  const asks = m.boot();
  const w = world({ expiresIn: 10 }, undefined, undefined, asks.refused, asks.signedIn);
  m.use(w);
  await asks.retry();
  for (let i = 0; i < 2; i++) {
    await signIn(w);
    await asks.retry();
    w.provider.refreshError = 'invalid_grant';
    await w.service.renewAhead(access);
    await asks.retry();
    w.clock.at -= 1000;
  }
  expect(m.store.asks.size).toBe(3);
  expect(m.open()).toEqual(['A3']);
});

test('an Asks raise that never settles does not hold a launch or renewal open', async () => {
  const entered = Promise.withResolvers<void>();
  const state = { read: async () => ({ ok: true }), write: async () => undefined };
  const signIn = signInAsksFeature({
    kernel: { clock: { nowMs: () => 1000 }, log: { warn: () => undefined }, state } as never,
    asks: () => ({
      raise: () => {
        entered.resolve();
        return new Promise(() => {});
      },
      close: async () => undefined,
      find: async () => ({ rows: [], next: null }) as never,
      show: async () => undefined,
    }),
    desired: async () => [{ server: 'linear', generation: 'unsigned', reason: 'no-token' }],
    nameOf: server => server,
  });
  const w = world({ expiresIn: 10 }, undefined, undefined, signIn.refused, signIn.signedIn);
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () => new Map<string, McpItem>([['linear', { url: URL, auth: 'oauth' }]]),
    held: async () => new Set(),
    renewal: w.service,
    layered: async () => new Set(['linear']),
    mcpFormat: () => 'json',
    signIn,
  });
  expect(await launch.parts(spec)).toEqual([]);
  await entered.promise;
  await signInProvider();
  w.clock.at += 20_000;
  w.provider.refreshError = 'invalid_grant';
  await w.service.refreshForLaunch([access]);
  expect(w.state.document.connections.linear?.needsSignIn).toBe(true);

  async function signInProvider() {
    const flow = await w.service.start('linear', { redirectUri: PWA_REDIRECT });
    await w.service.complete(flow.flowId, { callback: await w.provider.approve(flow.authorizeUrl) });
  }
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfigFiles } from '../../../../core/kernel/host/config/service.ts';
import { createNodeHostFs } from '../../../../core/kernel/host/state/host-fs.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import { MCP_WRAPPER_CONFIG } from '../../contract/index.ts';

test('the real config host holds disabling the gateway across restart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'rv-4141-config-'));
  try {
    const boot = () =>
      createConfigFiles({
        home,
        fs: createNodeHostFs(),
        clock: fixedClock('2026-12-21T00:00:00Z'),
        log: {
          debug: () => undefined,
          info: () => undefined,
          warn: () => undefined,
          error: () => undefined,
          child: () => ({}) as never,
        },
        binary: 'fy',
        etagKey: new Uint8Array(32).fill(7),
        defs: [{ plugin: 'mcp', def: MCP_WRAPPER_CONFIG }],
      });
    const files = boot();
    const result = await files.write('mcp', MCP_WRAPPER_CONFIG, undefined, 'enabled: false\n');
    expect(result.kind).toBe('held');
    expect(files.port('mcp').file(MCP_WRAPPER_CONFIG)?.enabled ?? true).toBe(true);
    const restarted = boot();
    await restarted.reload();
    expect(restarted.held()).toHaveLength(1);
    expect(restarted.port('mcp').file(MCP_WRAPPER_CONFIG)?.enabled ?? true).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
