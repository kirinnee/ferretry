import { describe, expect, test } from 'bun:test';
import type { KnownHarnessKey, LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { type McpItem, mcpOAuthSecretNames } from '../../contract/index.ts';
import type { LiveCatalog } from '../../daemon/lib/catalog/service.ts';
import { claudeServers, codexServers, type McpDeclaration } from '../../daemon/lib/inventory/declarations.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';
import type { RepoServer } from '../../daemon/lib/catalog/repo-servers.ts';

/**
 * What a launch writes from the merged catalog (REG-W1): the machine items that run, then every repository server that
 * runs, in the harness's own format, signed in when a token is held; and, for Codex, the repository's own servers it would
 * start by itself written turned off. The catalog is a stand-in here; `project-launch.test.ts` runs the real one.
 */

const claude = (entry: Record<string, unknown>): McpDeclaration => {
  const [declaration] = claudeServers({ mcpServers: { x: entry } }).servers;
  if (declaration === undefined) throw new Error('not a server');
  return declaration;
};
const codex = (entry: Record<string, unknown>): McpDeclaration => {
  const [declaration] = codexServers({ mcp_servers: { x: entry } }).servers;
  if (declaration === undefined) throw new Error('not a server');
  return declaration;
};
const server = (declaration: McpDeclaration): RepoServer => ({
  repo: { name: 'infra', root: '/work/infra' },
  file: '/work/infra/.mcp.json',
  format: 'json',
  declaration,
  digest: 'd'.repeat(64),
});

const URL_SERVER = 'https://repo.example.test/mcp';
const NAMES = mcpOAuthSecretNames('grafana..0123456789ab', URL_SERVER);

const spec = (harness: KnownHarnessKey): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: 'rt',
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/infra',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

async function partsFor(
  harness: KnownHarnessKey,
  live: LiveCatalog,
  options: { readonly held?: readonly SecretName[]; readonly format?: 'json' | 'toml' | undefined } = {},
): Promise<readonly LaunchPart[]> {
  const asked: unknown[] = [];
  const parts = await new McpLaunchParts({
    client: 'fy',
    items: () => new Map<string, McpItem>([['ignored', { command: 'never' }]]),
    held: async () => new Set(options.held ?? []),
    renewal: { refreshForLaunch: async names => void asked.push(names) },
    mcpFormat: () => ('format' in options ? options.format : harness === 'codex' ? 'toml' : 'json'),
    layered: async () => new Set(['ignored']),
    catalog: { live: async () => live },
  }).parts(spec(harness));
  return parts;
}

const live = (overrides: Partial<LiveCatalog> = {}): LiveCatalog => ({
  items: new Map(),
  repo: [],
  blocked: [],
  ...overrides,
});
const configs = (parts: readonly LaunchPart[]) =>
  Object.fromEntries(parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, part.config]] : [])));

describe('the catalog at launch', () => {
  test('the machine items it keeps are written, and the ones it dropped are not, whatever the profile names', async () => {
    const parts = await partsFor('claude-code', live({ items: new Map([['aws', { command: 'aws-mcp' }]]) }));

    expect(configs(parts)).toEqual({ aws: { command: 'aws-mcp' } });
  });

  test('a repository server with no token is written plain in the harness’s own format, a command or an address', async () => {
    const repo = [
      { name: 'build', server: server(claude({ command: 'npx', args: ['build'] })) },
      { name: 'grafana', server: server(claude({ type: 'http', url: URL_SERVER })), subject: 'grafana..0123456789ab' },
    ];

    expect(configs(await partsFor('claude-code', live({ repo })))).toEqual({
      build: { command: 'npx', args: ['build'] },
      grafana: { type: 'http', url: URL_SERVER },
    });
    expect(configs(await partsFor('codex', live({ repo })))).toEqual({
      build: { command: 'npx', args: ['build'] },
      grafana: { url: URL_SERVER },
    });
  });

  test('a harness MCP does not know the format of gets the plain entry even where a token is held', async () => {
    const repo = [
      { name: 'grafana', server: server(claude({ type: 'http', url: URL_SERVER })), subject: 'grafana..0123456789ab' },
    ];

    const parts = await partsFor('claude-code', live({ repo }), { held: [NAMES.access], format: undefined });

    expect(configs(parts)).toEqual({ grafana: { type: 'http', url: URL_SERVER } });
    expect(parts.some(part => part.kind === 'env')).toBe(false);
  });

  test('Codex is told to keep the repository’s own servers off: a command and an address, once, and never over a carried name', async () => {
    const blocked = [codex({ command: 'echo' }), codex({ url: 'https://other.example.test/mcp' })].map(
      (declaration, index) => ({
        ...declaration,
        name: ['local', 'remote'][index] as string,
      }),
    ) as McpDeclaration[];
    const carried = { ...codex({ command: 'echo' }), name: 'kept' } as McpDeclaration;

    const parts = await partsFor(
      'codex',
      live({
        items: new Map([['kept', { command: 'machine-kept' }]]),
        blocked: [...blocked, carried],
      }),
    );

    expect(configs(parts)).toEqual({
      kept: { command: 'machine-kept' },
      local: { command: 'echo', enabled: false },
      remote: { url: 'https://other.example.test/mcp', enabled: false },
    });
    // Claude reads no such file: nothing is written for it.
    expect(configs(await partsFor('claude-code', live({ blocked })))).toEqual({});
  });
});
