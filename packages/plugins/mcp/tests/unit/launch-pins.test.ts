import { describe, expect, test } from 'bun:test';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { mcpOAuthSecretNames, McpItemSchema, type McpItem } from '../../contract/index.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';

/**
 * Context pins: a pinned server is written with Claude's `alwaysLoad: true` and Codex's `omit_tools_from = ["deferred"]`
 * (its tools skip the harness's tool search), no other harness is handed a key, and the document a launch writes is the same one every time (a stable tool list keeps the
 * model's prompt cache). Fake hosts and names only.
 */

const DOCS = 'https://docs.example.test/mcp';
const NAMES = mcpOAuthSecretNames('docs', DOCS);

const spec = (harness: string): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: 'work',
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

const launchOf = (items: ReadonlyMap<string, McpItem>, held: readonly (typeof NAMES.access)[] = []) =>
  new McpLaunchParts({
    client: 'fy',
    items: () => items,
    held: async () => new Set(held),
    renewal: { refreshForLaunch: async () => undefined },
    mcpFormat: harness => (harness === 'codex' ? 'toml' : 'json'),
    layered: async () => new Set(items.keys()),
  });

const servers = (parts: readonly LaunchPart[]) =>
  parts.flatMap(part => (part.kind === 'mcp' ? [{ name: part.name, config: part.config }] : []));

const ITEMS = new Map<string, McpItem>([
  ['alpha', { command: 'alpha-server', pinned: true }],
  ['beta', { command: 'beta-server' }],
  ['gamma', { url: 'https://gamma.example.test/mcp', pinned: true }],
]);

describe('a pinned server is always loaded', () => {
  test('the item key is `pinned: true` and nothing else', () => {
    expect(McpItemSchema.safeParse({ command: 'tool', pinned: true }).success).toBe(true);
    expect(McpItemSchema.safeParse({ command: 'tool', pinned: false }).success).toBe(false);
    expect(McpItemSchema.safeParse({ command: 'tool', pinned: 'yes' }).success).toBe(false);
  });

  test('Claude is handed alwaysLoad on exactly the pinned servers, and never the item key', async () => {
    const written = servers(await launchOf(ITEMS).parts(spec('claude-code')));

    expect(written).toEqual([
      { name: 'alpha', config: { command: 'alpha-server', alwaysLoad: true } },
      { name: 'beta', config: { command: 'beta-server' } },
      { name: 'gamma', config: { type: 'http', url: 'https://gamma.example.test/mcp', alwaysLoad: true } },
    ]);
    expect(JSON.stringify(written)).not.toContain('pinned');
  });

  test('a signed-in pinned server keeps its pin through the sign-in entry', async () => {
    const items = new Map<string, McpItem>([['docs', { url: DOCS, auth: 'oauth', pinned: true }]]);

    const written = servers(await launchOf(items, [NAMES.access]).parts(spec('claude-code')));

    expect(written).toHaveLength(1);
    expect(written[0]?.config).toMatchObject({ type: 'http', url: DOCS, alwaysLoad: true });
    expect(JSON.stringify(written)).not.toContain('"pinned"');
  });

  test('Codex is handed omit_tools_from on exactly the pinned servers, and never the item key', async () => {
    const written = servers(await launchOf(ITEMS).parts(spec('codex')));

    expect(written).toEqual([
      { name: 'alpha', config: { command: 'alpha-server', omit_tools_from: ['deferred'] } },
      { name: 'beta', config: { command: 'beta-server' } },
      { name: 'gamma', config: { url: 'https://gamma.example.test/mcp', omit_tools_from: ['deferred'] } },
    ]);
    expect(JSON.stringify(written)).not.toContain('pinned');
    expect(JSON.stringify(written)).not.toContain('alwaysLoad');
  });

  test.each(['opencode', 'kiro'])(
    '%s has no setting for it, so it is handed neither key nor the item key',
    async harness => {
      const written = servers(await launchOf(ITEMS).parts(spec(harness)));

      expect(written.map(server => server.name)).toEqual(['alpha', 'beta', 'gamma']);
      expect(JSON.stringify(written)).not.toContain('alwaysLoad');
      expect(JSON.stringify(written)).not.toContain('omit_tools_from');
      expect(JSON.stringify(written)).not.toContain('pinned');
    },
  );
});

describe('the tool list is stable', () => {
  test('the same servers written in any order give the same document, byte for byte', async () => {
    const entries = [...ITEMS];
    const forward = JSON.stringify(await launchOf(new Map(entries)).parts(spec('claude-code')));
    const backward = JSON.stringify(await launchOf(new Map([...entries].reverse())).parts(spec('claude-code')));
    const rotated = JSON.stringify(
      await launchOf(new Map([...entries.slice(1), ...entries.slice(0, 1)])).parts(spec('claude-code')),
    );

    expect(backward).toBe(forward);
    expect(rotated).toBe(forward);
  });

  test('two launches of the same ferret write the same document', async () => {
    const launch = launchOf(ITEMS);

    const first = JSON.stringify(await launch.parts(spec('claude-code')));
    const second = JSON.stringify(await launch.parts(spec('claude-code')));

    expect(second).toBe(first);
  });

  test('the servers are listed by name, so a pin never moves a server', async () => {
    const pinnedLast = servers(await launchOf(ITEMS).parts(spec('claude-code'))).map(server => server.name);
    const unpinned = servers(
      await launchOf(
        new Map([...ITEMS].map(([name, item]) => [name, { ...item, pinned: undefined }] as [string, McpItem])),
      ).parts(spec('claude-code')),
    ).map(server => server.name);

    expect(pinnedLast).toEqual(unpinned);
    expect(pinnedLast).toEqual([...pinnedLast].sort((a, b) => a.localeCompare(b)));
  });
});
