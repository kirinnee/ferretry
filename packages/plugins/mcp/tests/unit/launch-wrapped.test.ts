import { describe, expect, test } from 'bun:test';
import type { KnownHarnessKey, LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import type { RuntimeId } from '@ferretry/plugin-runtimes/contract';
import { type McpItem, mcpOAuthSecretNames, mcpWrapperUrl } from '../../contract/index.ts';
import { claudeServers, codexServers } from '../../daemon/lib/inventory/declarations.ts';
import { McpLaunchParts, type McpLaunchWrappers } from '../../daemon/lib/launch-parts.ts';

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
  options: { held?: readonly SecretName[]; parked?: boolean; format?: 'json' | 'toml' | undefined; acp?: boolean } = {},
) {
  const asked: Ask[] = [];
  const wrappers: McpLaunchWrappers = {
    endpoint: async request => {
      asked.push(request);
      return options.parked === true ? undefined : mcpWrapperUrl('127.0.0.1', 41_000, credentialOf(request.ferret));
    },
  };
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () => ITEMS,
    held: async () => new Set(options.held ?? [NAMES.access, SSE_NAMES.access]),
    renewal: { refreshForLaunch: async () => {} },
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
    project: async () => ({ root: '', servers: {}, env: {} }),
    wrappers,
  });
  return { launch, asked };
}

const configOf = (parts: readonly LaunchPart[], name: string): unknown =>
  parts.find(part => part.kind === 'mcp' && part.name === name && 'config' in part)?.['config' as never];

const WRAPPER = mcpWrapperUrl('127.0.0.1', 41_000, credentialOf('f1'));

describe('a signed-in server reaches the harness through its wrapper', () => {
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

describe('the token route’s read of a ferret’s launch', () => {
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
