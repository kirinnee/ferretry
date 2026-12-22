import { describe, expect, test } from 'bun:test';
import type { KnownHarnessKey, LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import type { RuntimeId } from '@ferretry/plugin-runtimes/contract';
import { type McpItem, mcpOAuthSecretNames, mcpWrapperUrl } from '../../contract/index.ts';
import { claudeServers, codexServers } from '../../daemon/lib/inventory/declarations.ts';
import { McpLaunchParts, type McpLaunchWrappers } from '../../daemon/lib/launch-parts.ts';
import type { LiveCatalog } from '../../daemon/lib/catalog/service.ts';
import type { RepoServer } from '../../daemon/lib/catalog/repo-servers.ts';
import { wrappersFeature } from '../../daemon/features/wrappers/index.ts';
import { TokenLaunchBindings, tokenBindingSubject } from '../../daemon/lib/token-bindings.ts';
import type { McpTokenBindingsFile } from '../../contract/index.ts';
import type { WrapperLaunch } from '../../daemon/lib/wrapper/launch.ts';
import { FakeClock, FakeLauncher } from '../support/wrapper-fakes.ts';

/**
 * A signed-in server goes to every harness as the plain address of ITS WRAPPER under the server's own name: no header, no
 * helper, no `bearer_token_env_var`, no variable and no secret name anywhere in what the harness reads or in the launch's
 * environment (docs/mcp-oauth.md › One wrapper per server). Fake hosts, names and credentials only.
 */
const SERVER = 'https://mcp.example.test/mcp';
const SSE_SERVER = 'https://mcp.example.test/sse';
const NAMES = mcpOAuthSecretNames('linear', SERVER);
const SSE_NAMES = mcpOAuthSecretNames('legacy', SSE_SERVER);
const credentialOf = (ferret: string): string => `${ferret}`.padEnd(43, 'z');

const ITEMS: ReadonlyMap<string, McpItem> = new Map<string, McpItem>([
  ['linear', { url: SERVER, auth: 'oauth' }],
  ['legacy', { url: SSE_SERVER, auth: 'oauth' }],
  ['lint', { command: 'npx', args: ['lint-mcp'] }],
]);

const specFor = (harness: string, ferret = 'f1'): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId(ferret),
    runtime: 'rt' as RuntimeId,
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

interface Ask {
  readonly server: string;
  readonly url: string;
  readonly access: SecretName;
  readonly ferret: string;
}

function rig(
  options: {
    held?: readonly SecretName[];
    parked?: boolean;
    format?: 'json' | 'toml' | undefined;
    acp?: boolean;
    enabled?: boolean;
    retryable?: boolean;
  } = {},
) {
  const asked: Ask[] = [];
  const launched: Array<{ ferret: string; servers: string[] }> = [];
  const leftOut: string[] = [];
  const committed = new Map<string, SecretName>([[SSE_NAMES.variable, SSE_NAMES.access]]);
  if (options.enabled === false) committed.set(NAMES.variable, NAMES.access);
  const wrappers: McpLaunchWrappers = {
    endpoint: async request => {
      asked.push(request);
      return options.parked === true ? undefined : mcpWrapperUrl('127.0.0.1', 41_000, credentialOf(request.ferret));
    },
    launched: (ferret, servers) => void launched.push({ ferret, servers: [...servers] }),
  };
  const launch = new McpLaunchParts({
    tokenBindings: { preparing: async () => async () => undefined, committed: async () => committed },
    client: 'fy',
    items: () => ITEMS,
    held: async () => new Set(options.held ?? [NAMES.access, SSE_NAMES.access]),
    renewal: { refreshForLaunch: async () => (options.retryable ? new Set([NAMES.access]) : undefined) },
    mcpFormat: harness =>
      'format' in options
        ? options.format
        : harness === 'codex'
          ? 'toml'
          : harness === 'claude-code'
            ? 'json'
            : undefined,
    mcpAcp: () => options.acp === true,
    layered: async () => new Set(ITEMS.keys()),
    wrappers,
    ...(options.enabled === undefined ? {} : { wrappersEnabled: () => options.enabled === true }),
    signIn: { leftOut: server => void leftOut.push(server) },
  });
  return { launch, asked, launched, leftOut, wrappers };
}

const configOf = (parts: readonly LaunchPart[], name: string): unknown =>
  parts.find(part => part.kind === 'mcp' && part.name === name && 'config' in part)?.['config' as never];

const WRAPPER = mcpWrapperUrl('127.0.0.1', 41_000, credentialOf('f1'));

describe('a signed-in server reaches the harness through its wrapper', () => {
  test('a missing access token during retryable recovery leaves the server out without asking for sign-in', async () => {
    const { launch, leftOut } = rig({ held: [SSE_NAMES.access], retryable: true });
    expect(configOf(await launch.parts(specFor('claude-code')), 'linear')).toBeUndefined();
    expect(leftOut).toEqual([]);
  });
  test('Claude gets a plain http entry at the wrapper: no header, no helper, no variable', async () => {
    const { launch, asked } = rig();
    const parts = await launch.parts(specFor('claude-code'));
    expect(configOf(parts, 'linear')).toEqual({ type: 'http', url: WRAPPER });
    expect(asked[0]).toEqual({ server: 'linear', url: SERVER, access: NAMES.access, ferret: 'f1' });
  });

  test('Codex gets only a url: no token and no bearer_token_env_var', async () => {
    const { launch } = rig();
    const parts = await launch.parts(specFor('codex'));
    expect(configOf(parts, 'linear')).toEqual({ url: WRAPPER });
    expect(Object.keys(configOf(parts, 'linear') as object)).not.toContain('bearer_token_env_var');
  });

  test('nothing of the sign-in is anywhere in what the launch hands the ferret: no variable, no secret name, no env binding for it', async () => {
    for (const harness of ['claude-code', 'codex']) {
      const { launch } = rig({ held: [NAMES.access] });
      const parts = await launch.parts(specFor(harness));
      const written = JSON.stringify(parts);
      expect(written).not.toContain(NAMES.variable);
      expect(written).not.toContain(NAMES.access);
      expect(written).not.toContain('headersHelper');
      expect(written).not.toContain('Authorization');
      expect(written).not.toContain('bearer');
      expect(parts.some(part => part.kind === 'env')).toBe(false);
    }
  });

  test('the wrapper’s address is the server’s own name, and the inventory reads it back as a plain http server', async () => {
    const { launch } = rig();
    const claude = claudeServers({
      mcpServers: { linear: configOf(await launch.parts(specFor('claude-code')), 'linear') },
    });
    const codex = codexServers({ mcp_servers: { linear: configOf(await launch.parts(specFor('codex')), 'linear') } });
    expect(claude.problems).toEqual([]);
    expect(claude.servers[0]).toMatchObject({ name: 'linear', transport: 'http', url: WRAPPER });
    expect((claude.servers[0] as { headers?: unknown } | undefined)?.headers ?? {}).toEqual({});
    expect(codex.problems).toEqual([]);
    expect(codex.servers[0]).toMatchObject({ name: 'linear', transport: 'http', url: WRAPPER });
    expect(codex.servers[0]).not.toHaveProperty('bearerVariable');
  });

  test('every ferret gets a credential of its own', async () => {
    const { launch } = rig();
    const first = configOf(await launch.parts(specFor('codex', 'f1')), 'linear');
    const second = configOf(await launch.parts(specFor('codex', 'f2')), 'linear');
    expect(first).not.toEqual(second);
  });

  test('a harness that takes servers over ACP, or has no MCP format, is handed the wrapper address too', async () => {
    const acp = rig({ format: undefined, acp: true });
    expect(configOf(await acp.launch.parts(specFor('dsh')), 'linear')).toEqual({
      url: mcpWrapperUrl('127.0.0.1', 41_000, credentialOf('f1')),
      auth: 'oauth',
    });
    const bare = rig({ format: undefined });
    expect(configOf(await bare.launch.parts(specFor('claude-code')), 'linear')).toMatchObject({ url: WRAPPER });
  });

  test('a server nobody signed in to is left out, and its wrapper is never asked for', async () => {
    const { launch, asked } = rig({ held: [] });
    const parts = await launch.parts(specFor('claude-code'));
    expect(configOf(parts, 'linear')).toBeUndefined();
    expect(asked).toEqual([]);
    expect(configOf(parts, 'lint')).toEqual({ command: 'npx', args: ['lint-mcp'] });
  });

  test('a parked wrapper leaves the server out: it is never written with a token instead', async () => {
    const { launch } = rig({ parked: true });
    const parts = await launch.parts(specFor('claude-code'));
    expect(configOf(parts, 'linear')).toBeUndefined();
    expect(JSON.stringify(parts)).not.toContain(NAMES.variable);
  });

  test('a legacy /sse address has no wrapper and keeps its variable and header', async () => {
    const { launch, asked } = rig();
    const parts = await launch.parts(specFor('claude-code'));
    expect(asked.map(ask => ask.server)).toEqual(['linear']);
    expect(configOf(parts, 'legacy')).toMatchObject({
      type: 'sse',
      headers: { Authorization: `Bearer \${${SSE_NAMES.variable}}` },
    });
  });
});

describe('which wrappers a launch was given', () => {
  test('a preparation carries one attempt through its grants and completion; read-only binding checks prepare nothing', async () => {
    const t = rig();
    const prepared: string[] = [];
    t.wrappers.preparing = async subject => {
      prepared.push(subject.ferret);
      return 'pending-launch';
    };
    const finished: string[] = [];
    t.wrappers.launched = (_ferret, _servers, attempt) => {
      if (attempt !== undefined) finished.push(attempt);
    };
    await t.launch.parts(specFor('claude-code'));
    expect(t.asked[0]).toMatchObject({ server: 'linear', attempt: 'pending-launch' });
    expect(prepared).toEqual(['f1']);
    expect(finished).toEqual(['pending-launch']);
    await t.launch.wrappedServers(specFor('claude-code'));
    expect(prepared).toEqual(['f1']);
  });
  test('a launch says which servers it was given an address for, so the ferret’s grant on any other ends', async () => {
    const { launch, launched } = rig();
    await launch.parts(specFor('claude-code'));
    expect(launched).toEqual([{ ferret: 'f1', servers: ['linear'] }]);
  });

  test('a server left out (no token held, or its wrapper parked) is not among them', async () => {
    for (const options of [{ held: [] as SecretName[] }, { parked: true }]) {
      const { launch, launched } = rig(options);
      await launch.parts(specFor('claude-code'));
      expect(launched).toEqual([{ ferret: 'f1', servers: [] }]);
    }
  });

  test('a wrapperless setup says nothing', async () => {
    const { launch } = rig();
    const bare = new McpLaunchParts({
      client: 'fy',
      items: () => ITEMS,
      held: async () => new Set([NAMES.access]),
      renewal: { refreshForLaunch: async () => {} },
      mcpFormat: () => 'json',
      layered: async () => new Set(ITEMS.keys()),
    });
    await bare.parts(specFor('claude-code'));
    expect(await bare.wrappedServers(specFor('claude-code'))).toEqual(new Set());
    expect(launch).toBeDefined();
  });

  test('what a launch WOULD carry now is read without starting or asking for anything', async () => {
    const { launch, asked, launched } = rig();
    expect(await launch.wrappedServers(specFor('claude-code'))).toEqual(new Set(['linear']));
    expect(asked).toEqual([]);
    expect(launched).toEqual([]);
  });

  test('a server nobody signed in to is not carried now', async () => {
    const { launch } = rig({ held: [] });
    expect(await launch.wrappedServers(specFor('claude-code'))).toEqual(new Set());
  });
});

describe('a server left out for no token is reported once per launch, to the sign-in request', () => {
  test('a launch that leaves a server out says so, and still starts', async () => {
    const { launch, leftOut } = rig({ held: [] });
    const parts = await launch.parts(specFor('claude-code'));
    expect(configOf(parts, 'linear')).toBeUndefined();
    expect(leftOut).toEqual(['legacy', 'linear']);
    // Every other server is there: the ferret starts.
    expect(configOf(parts, 'lint')).toEqual({ command: 'npx', args: ['lint-mcp'] });
  });

  test('a read of what a launch would carry (the token route, the sweep) reports nothing', async () => {
    const { launch, leftOut } = rig({ held: [] });
    await launch.bindings({
      ferret: ferretId('f1'),
      harness: 'claude-code' as KnownHarnessKey,
      runtime: 'rt' as RuntimeId,
      folder: '/work/app' as never,
    });
    await launch.wrappedServers(specFor('claude-code') as never);
    expect(leftOut).toEqual([]);
  });

  test('a server that holds a token is not reported', async () => {
    const { launch, leftOut } = rig();
    await launch.parts(specFor('claude-code'));
    expect(leftOut).toEqual([]);
  });
});

describe('the gateway switched off', () => {
  test('Claude is given the old way: the variable, the Authorization header and the helper; no wrapper is asked for', async () => {
    const { launch, asked } = rig({ enabled: false });
    const parts = await launch.parts(specFor('claude-code'));
    expect(asked).toEqual([]);
    expect(configOf(parts, 'linear')).toMatchObject({
      type: 'http',
      url: SERVER,
      headers: { Authorization: `Bearer \${${NAMES.variable}}` },
    });
    expect(JSON.stringify(configOf(parts, 'linear'))).toContain('headersHelper');
    expect(parts.some(part => part.kind === 'env')).toBe(true);
  });

  test('Codex is given launch-time bearer_token_env_var', async () => {
    const { launch, asked } = rig({ enabled: false });
    const parts = await launch.parts(specFor('codex'));
    expect(asked).toEqual([]);
    expect(configOf(parts, 'linear')).toMatchObject({ url: SERVER, bearer_token_env_var: NAMES.variable });
  });

  test('an ACP harness, which cannot read a token, has the server left out: never written with one it cannot read', async () => {
    const { launch, asked } = rig({ enabled: false, format: undefined, acp: true });
    const parts = await launch.parts(specFor('dsh'));
    expect(configOf(parts, 'linear')).toBeUndefined();
    expect(asked).toEqual([]);
    expect(JSON.stringify(parts)).not.toContain(NAMES.variable);
  });

  test('with the gateway on, an ACP harness still gets the wrapper address', async () => {
    const { launch } = rig({ enabled: true, format: undefined, acp: true });
    expect(configOf(await launch.parts(specFor('dsh')), 'linear')).toMatchObject({ url: WRAPPER });
  });

  test('the sweep is told nothing about what a launch carries (the grants already handed out keep working)', async () => {
    const { launch } = rig({ enabled: false });
    expect(await launch.wrappedServers(specFor('claude-code') as never)).toBeUndefined();
  });

  test('off-mode preparation preserves old grants and bindings; only A’s real durable commit replaces them', async () => {
    const clock = new FakeClock();
    const launcher = new FakeLauncher();
    let enabled = true;
    let issued = 0;
    let sweep = async (): Promise<void> => {};
    let file: McpTokenBindingsFile = { format: 2, evidence: [] };
    const bindings = new TokenLaunchBindings({
      read: async () => file,
      write: async next => {
        file = next;
      },
    });
    const spec = specFor('claude-code');
    let receipt: WrapperLaunch = { id: 'f1', subject: spec, launchId: 'a'.repeat(64), launchedAt: clock.nowMs() - 1 };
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
      vault: { mintedValue: async () => 'fake-wrapper-token' } as never,
      launcher,
      execPath: '/bin/fyd',
      credential: () => String(++issued).padStart(43, 'k'),
      enabled: () => enabled,
    });
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => new Map([['linear', { url: SERVER, auth: 'oauth' }]]),
      held: async () => new Set([NAMES.access]),
      renewal: { refreshForLaunch: async () => undefined },
      layered: async () => new Set(['linear']),
      mcpFormat: () => 'json',
      wrappers: wrapping.launch,
      wrappersEnabled: () => enabled,
      tokenBindings: {
        preparing: async subject => {
          const at = clock.nowMs();
          const previous = receipt.launchId;
          return async (received, attempt) =>
            bindings.prepared(
              {
                ferret: subject.ferret,
                at,
                previous,
                subject: tokenBindingSubject(subject),
                attempt: attempt!,
                bindings: Object.fromEntries(received),
              },
              [receipt],
            );
        },
        committed: () => bindings.committed(receipt),
      },
    });
    wrapping.keep({
      running: async () => [receipt],
      wrappedBy: subject => launch.wrappedServers(subject),
      resolve: async () => ({ url: SERVER, access: NAMES.access }),
    });
    await launch.parts(spec);
    expect(wrapping.wrappers.snapshot().grants).toHaveLength(0);
    receipt = { ...receipt, launchId: 'b'.repeat(64), launchedAt: clock.nowMs() + 1 };
    await wrapping.committed('f1');
    expect(wrapping.wrappers.snapshot().grants).toHaveLength(1);

    enabled = false;
    await clock.advance(2);
    await launch.parts(spec);
    await wrapping.committed('f1'); // Another source can still refuse: Ferrets has not committed a replacement.
    expect(wrapping.wrappers.snapshot().grants).toHaveLength(1);
    expect((await launch.bindings(spec)).has(NAMES.variable)).toBe(false);
    expect(launcher.processes).toHaveLength(1);

    receipt = { ...receipt, launchId: 'c'.repeat(64), launchedAt: clock.nowMs() + 2 };
    await wrapping.committed('f1');
    expect(wrapping.wrappers.snapshot().grants).toHaveLength(0);
    expect((await launch.bindings(spec)).get(NAMES.variable)).toBe(NAMES.access);
    enabled = true;
    expect((await launch.bindings(spec)).get(NAMES.variable)).toBe(NAMES.access);
    await clock.advance(3);
    await launch.parts(spec);
    expect((await launch.bindings(spec)).get(NAMES.variable)).toBe(NAMES.access);
    receipt = { ...receipt, launchId: 'd'.repeat(64), launchedAt: clock.nowMs() + 3 };
    await sweep(); // The durable receipt also commits bindings when the hook was missed.
    expect((await launch.bindings(spec)).has(NAMES.variable)).toBe(false);
  });
});

describe('the token route’s read of a ferret’s launch', () => {
  test('switching off does not give a wrapper-only launch a direct-token binding', async () => {
    const options = { enabled: true };
    const { launch } = rig(options);
    await launch.parts(specFor('claude-code'));
    options.enabled = false;
    expect((await launch.bindings(specFor('claude-code'))).has(NAMES.variable)).toBe(false);
  });

  test('switching on preserves the helper binding of a committed direct-token launch', async () => {
    const options = { enabled: false };
    const { launch } = rig(options);
    await launch.parts(specFor('claude-code'));
    options.enabled = true;
    expect((await launch.bindings(specFor('claude-code'))).get(NAMES.variable)).toBe(NAMES.access);
  });
  test('starts no wrapper and binds no variable for a wrapped server', async () => {
    const { launch, asked } = rig();
    const bound = await launch.bindings({
      ferret: ferretId('f1'),
      harness: 'claude-code' as KnownHarnessKey,
      runtime: 'rt' as RuntimeId,
      folder: '/work/app' as never,
    });
    expect(asked).toEqual([]);
    expect([...bound.keys()]).toEqual([SSE_NAMES.variable]);
  });
});

describe('a repository server the person signed in to goes through its wrapper too', () => {
  const REPO_URL = 'https://repo.example.test/mcp';
  const REPO_SSE = 'https://repo.example.test/sse';
  const SUBJECT = 'grafana..0123456789ab';
  const REPO_NAMES = mcpOAuthSecretNames(SUBJECT, REPO_URL);
  const REPO_SSE_NAMES = mcpOAuthSecretNames(SUBJECT, REPO_SSE);

  const repoServer = (entry: Record<string, unknown>): RepoServer => {
    const [declaration] = claudeServers({ mcpServers: { x: entry } }).servers;
    if (declaration === undefined) throw new Error('not a server');
    return {
      repo: { name: 'infra', root: '/work/app' },
      file: '/work/app/.mcp.json',
      format: 'json',
      declaration,
      digest: 'd'.repeat(64),
    };
  };
  const live: LiveCatalog = {
    items: new Map(),
    blocked: [],
    repo: [
      {
        name: 'grafana',
        subject: SUBJECT,
        server: repoServer({
          type: 'http',
          url: REPO_URL,
          headers: { 'X-Team': 'infra', Authorization: 'Bearer ${TEAM_TOKEN}' },
        }),
      },
      { name: 'legacy', subject: SUBJECT, server: repoServer({ type: 'sse', url: REPO_SSE }) },
      { name: 'build', subject: undefined, server: repoServer({ command: 'npx', args: ['build'] }) },
    ],
  } as unknown as LiveCatalog;

  function repoRig(
    options: {
      held?: readonly SecretName[];
      parked?: boolean;
      parkedServer?: string;
      renew?: boolean;
      attempt?: string;
      live?: LiveCatalog;
      settingsNames?: readonly string[];
      bindScreens?: NonNullable<ConstructorParameters<typeof McpLaunchParts>[0]['bindScreens']>;
    } = {},
  ) {
    const asked: Ask[] = [];
    const launch = new McpLaunchParts({
      tokenBindings: {
        preparing: async () => async () => undefined,
        committed: async () => new Map([[REPO_SSE_NAMES.variable, REPO_SSE_NAMES.access]]),
      },
      client: 'fy',
      items: () => new Map(),
      held: async () => new Set(options.held ?? [REPO_NAMES.access, REPO_SSE_NAMES.access]),
      renewal: { refreshForLaunch: async () => {} },
      mcpFormat: harness => (harness === 'codex' ? 'toml' : 'json'),
      layered: async () => new Set(),
      reservedNames: async () => new Set(options.settingsNames ?? []),
      catalog: { live: async () => options.live ?? live },
      ...(options.bindScreens === undefined ? {} : { bindScreens: options.bindScreens }),
      wrappers: {
        ...(options.attempt === undefined ? {} : { preparing: async () => options.attempt ?? '' }),
        endpoint: async request => {
          asked.push(request);
          return options.parked === true || options.parkedServer === request.server
            ? undefined
            : mcpWrapperUrl('127.0.0.1', 41_000, credentialOf(request.ferret));
        },
      },
    });
    return { launch, asked };
  }

  test('Claude gets the wrapper’s plain address: none of the repository’s own headers, and no token anywhere', async () => {
    const { launch, asked } = repoRig();
    const parts = await launch.parts(specFor('claude-code'));
    expect(configOf(parts, 'grafana')).toEqual({ type: 'http', url: WRAPPER });
    expect(asked[0]).toEqual({ server: SUBJECT, url: REPO_URL, access: REPO_NAMES.access, ferret: 'f1' });
    const written = JSON.stringify(parts);
    expect(written).not.toContain(REPO_NAMES.variable);
    expect(written).not.toContain('TEAM_TOKEN');
    expect(parts.some(part => part.kind === 'env' && REPO_NAMES.variable in part.env)).toBe(false);
  });

  test('a repository wrapper grant belongs to the same preparation attempt as the launch', async () => {
    const t = repoRig({ attempt: 'pending-repository-launch' });
    await t.launch.parts(specFor('claude-code'));
    expect(t.asked[0]).toMatchObject({ server: SUBJECT, attempt: 'pending-repository-launch' });
  });

  test('Codex gets only the address under an isolated name, with the original name pinned disabled', async () => {
    const { launch } = repoRig();
    const parts = await launch.parts(specFor('codex'));
    const part = parts.find(each => each.kind === 'mcp' && each.name === 'grafana-wrapped');
    expect(part).toMatchObject({ config: { url: WRAPPER }, pin: true });
    expect(JSON.stringify(part)).not.toContain('bearer_token_env_var');
    expect(configOf(parts, 'grafana')).toEqual({ url: 'http://localhost.invalid/', enabled: false });
    expect(configOf(parts, 'legacy')).toEqual({ url: 'http://localhost.invalid/', enabled: false });
  });

  test('the wrapper alias avoids every machine, live-repo and blocked-repo name and retains its screen identity', async () => {
    const identity = { kind: 'repo', repo: 'repo-key', server: 'grafana', digest: 'd'.repeat(64) };
    let bindings: unknown;
    const extra = {
      ...live,
      items: new Map([['grafana-wrapped', { command: 'machine-server' }]]),
      repo: live.repo.map(entry => (entry.name === 'grafana' ? { ...entry, screenIdentity: identity } : entry)),
      blocked: [{ name: 'grafana-wrapped-wrapped', remote: true, file: '/work/app/.codex/config.toml', loaded: true }],
    } as unknown as LiveCatalog;
    const { launch } = repoRig({
      live: extra,
      bindScreens: async (_ferret, recorded) => {
        bindings = recorded;
      },
    });
    const parts = await launch.parts(specFor('codex'));
    expect(configOf(parts, 'grafana-wrapped-wrapped-wrapped')).toEqual({ url: WRAPPER });
    expect(bindings).toMatchObject({ 'grafana-wrapped-wrapped-wrapped': identity });
    expect(bindings).not.toHaveProperty('grafana');
    expect(configOf(parts, 'grafana-wrapped')).toEqual({ command: 'machine-server' });
  });

  test('aliases stay stable across repeated launches, catalog reordering and another wrapper being parked', async () => {
    const secondUrl = 'https://second.example.test/mcp';
    const first = live.repo.find(entry => entry.name === 'grafana')!;
    const second = {
      ...first,
      name: 'grafana-wrapped',
      subject: 'second',
      server: repoServer({ type: 'http', url: secondUrl }),
    };
    const held = [REPO_NAMES.access, mcpOAuthSecretNames('second', secondUrl).access];
    const fixture = { ...live, repo: [first, second] };
    for (const entries of [fixture.repo, [...fixture.repo].reverse()]) {
      for (const parkedServer of [undefined, SUBJECT]) {
        const { launch } = repoRig({
          live: { ...fixture, repo: entries },
          held,
          ...(parkedServer === undefined ? {} : { parkedServer }),
        });
        for (let turn = 0; turn < 2; turn++) {
          const parts = await launch.parts(specFor('codex'));
          expect(configOf(parts, 'grafana-wrapped-wrapped-wrapped')).toEqual({ url: WRAPPER });
          expect(configOf(parts, 'grafana-wrapped')).toEqual({ url: 'http://localhost.invalid/', enabled: false });
          expect(parts.filter(part => part.kind === 'mcp' && part.pin !== true)).toEqual([]);
        }
      }
    }
  });

  test('a wrapper never replaces a runtime-settings server, including a disabled settings name', async () => {
    const { launch } = repoRig({ settingsNames: ['grafana-wrapped', 'grafana-wrapped-wrapped'] });
    const parts = await launch.parts(specFor('codex'));
    expect(configOf(parts, 'grafana-wrapped-wrapped-wrapped')).toEqual({ url: WRAPPER });
    expect(configOf(parts, 'grafana-wrapped')).toBeUndefined();
    expect(configOf(parts, 'grafana-wrapped-wrapped')).toBeUndefined();
  });

  test('a parked wrapper leaves the server out; a server nobody signed in to stays plain; a legacy /sse one keeps its header', async () => {
    const parked = await repoRig({ parked: true }).launch.parts(specFor('claude-code'));
    expect(configOf(parked, 'grafana')).toBeUndefined();
    const unsigned = await repoRig({ held: [] }).launch.parts(specFor('claude-code'));
    expect(configOf(unsigned, 'grafana')).toMatchObject({ type: 'http', url: REPO_URL });
    const sse = repoRig();
    expect(configOf(await sse.launch.parts(specFor('claude-code')), 'legacy')).toMatchObject({
      type: 'sse',
      headers: { Authorization: `Bearer \${${REPO_SSE_NAMES.variable}}` },
    });
    expect(sse.asked.map(ask => ask.server)).toEqual([SUBJECT]);
  });

  test('the token route’s read starts no wrapper for it', async () => {
    const { launch, asked } = repoRig();
    const bound = await launch.bindings({
      ferret: ferretId('f1'),
      harness: 'claude-code' as KnownHarnessKey,
      runtime: 'rt' as RuntimeId,
      folder: '/work/app' as never,
    });
    expect(asked).toEqual([]);
    expect([...bound.keys()]).toEqual([REPO_SSE_NAMES.variable]);
  });

  test('the sweep reads a repository wrapper binding without starting its wrapper or renewing', async () => {
    const { launch, asked } = repoRig();
    expect([...((await launch.wrappedServers(specFor('claude-code'))) ?? [])]).toEqual([SUBJECT]);
    expect(asked).toEqual([]);
  });
});
