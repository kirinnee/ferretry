import { describe, expect, test } from 'bun:test';
import type { KnownHarnessKey, LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import type { RuntimeId } from '@ferretry/plugin-runtimes/contract';
import { McpItemSchema, type McpItem, mcpOAuthSecretNames } from '../../contract/index.ts';
import { componentsOf } from '../../daemon/lib/inventory/runtime-wiring.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';

/**
 * A machine add writes ONE item marked `everywhere: true`; a launch carries it for every runtime, whatever that
 * runtime's profile stack names, so a profile made after the add has it too. An `auth: oauth` server with no token
 * held is left out for Claude AND Codex (the harness never starts its own login); a signed-in one carries the header
 * (and Claude's headersHelper) or Codex's variable. Fake hosts and names only.
 */

const SERVER = 'https://mcp.example.test/mcp';
const NAMES = mcpOAuthSecretNames('mobbin', SERVER);

const specFor = (harness: KnownHarnessKey, runtime: string): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: runtime as RuntimeId,
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

const ITEMS: ReadonlyMap<string, McpItem> = new Map<string, McpItem>([
  ['mobbin', { url: SERVER, auth: 'oauth', everywhere: true }],
  ['docs', { url: 'https://docs.example.test/mcp', everywhere: true }],
  ['lint', { command: 'npx', args: ['lint-mcp'] }],
]);

/** `layers`: what each runtime's profile stack names (nothing here names `mobbin`). */
async function partsFor(
  harness: KnownHarnessKey,
  runtime: string,
  held: readonly SecretName[],
): Promise<readonly LaunchPart[]> {
  return await new McpLaunchParts({
    client: 'fy',
    items: () => ITEMS,
    held: async () => new Set(held),
    renewal: { refreshForLaunch: async () => {} },
    mcpFormat: harness => (harness === 'codex' ? 'toml' : 'json'),
    layered: async name => (name === 'old' ? new Set(['lint']) : new Set()),
    project: async () => ({ root: '', servers: {}, env: {} }),
  }).parts(specFor(harness, runtime));
}

const configOf = (parts: readonly LaunchPart[], name: string): unknown =>
  parts.find(part => part.kind === 'mcp' && part.name === name && 'config' in part)?.['config' as never];

describe('an everywhere item at launch', () => {
  test('reaches a runtime whose profile stack names nothing, including one made after the add', async () => {
    const parts = await partsFor('claude-code', 'made-after-the-add', []);

    expect(configOf(parts, 'docs')).toEqual({ type: 'http', url: 'https://docs.example.test/mcp' });
    // A plain item no layer names stays out; the one a layer names stays in.
    expect(configOf(parts, 'lint')).toBeUndefined();
    expect(configOf(await partsFor('claude-code', 'old', []), 'lint')).toBeDefined();
  });

  test('a launch with no runtime carries none, as before', async () => {
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => ITEMS,
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => {} },
      mcpFormat: () => 'json',
      layered: async () => new Set(),
      project: async () => ({ root: '', servers: {}, env: {} }),
    });
    const { runtime: _runtime, ...bare } = specFor('claude-code', 'x') as LaunchSpec;

    expect(configOf(await launch.parts(bare), 'docs')).toBeUndefined();
  });

  test('is carried by the Codex runtime too', async () => {
    expect(configOf(await partsFor('codex', 'made-after-the-add', []), 'docs')).toEqual({
      url: 'https://docs.example.test/mcp',
    });
  });

  test('a signing-in everywhere server with no token is left out for Claude and for Codex', async () => {
    for (const harness of ['claude-code', 'codex'] as const) {
      const parts = await partsFor(harness, 'rt', []);
      expect(configOf(parts, 'mobbin')).toBeUndefined();
      // Nothing is bound for it either: no variable, no reference.
      expect(JSON.stringify(parts)).not.toContain(NAMES.variable);
    }
  });

  test('once signed in it carries the Bearer header and headersHelper (Claude) or the variable (Codex), by reference only', async () => {
    const claude = await partsFor('claude-code', 'rt', [NAMES.access]);
    expect(configOf(claude, 'mobbin')).toMatchObject({
      type: 'http',
      url: SERVER,
      headers: { Authorization: `Bearer \${${NAMES.variable}}` },
      headersHelper: expect.stringContaining('fy'),
    });
    const codex = await partsFor('codex', 'rt', [NAMES.access]);
    expect(configOf(codex, 'mobbin')).toEqual({ url: SERVER, bearer_token_env_var: NAMES.variable });
    expect(codex.find(part => part.kind === 'env')).toMatchObject({
      env: { [NAMES.variable]: expect.stringContaining(NAMES.access) },
    });
  });
});

describe('the item file and the inventory', () => {
  test('everywhere is a literal true: false, or on a bad item, is refused', () => {
    expect(McpItemSchema.safeParse({ url: SERVER, everywhere: true }).success).toBe(true);
    expect(McpItemSchema.safeParse({ url: SERVER, everywhere: false }).success).toBe(false);
    expect(McpItemSchema.safeParse({ everywhere: true }).success).toBe(false);
  });

  test('every runtime is listed as carrying an everywhere item, and only the layered ones for the rest', async () => {
    const runtimes = {
      list: async () => [{ id: 'a' }, { id: 'b' }],
      layers: async (id: string) => ({ mcp: id === 'a' ? ['lint'] : [] }),
      homes: async () => [],
    };
    const components = await componentsOf(ITEMS, runtimes as never);

    expect(components.find(component => component.name === 'mobbin')?.runtimes).toEqual(['a', 'b']);
    expect(components.find(component => component.name === 'lint')?.runtimes).toEqual(['a']);
  });
});
