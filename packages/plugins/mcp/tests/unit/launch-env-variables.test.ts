import { describe, expect, test } from 'bun:test';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { RuntimeId } from '@ferretry/plugin-runtimes/contract';
import type { McpItem } from '../../contract/index.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';

/**
 * A harness that reads `${VARIABLE}` in a server's `env` (`HarnessFacts.mcp.envVariables`) is given the variable in its
 * file and the Vault reference in the launch's `env` part. Any other harness keeps the reference as configured.
 * Fake names only: no value exists here.
 */
const specFor = (harness: string): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: 'rt' as RuntimeId,
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

const ref = (name: string): string => `\${secret:${name}}`;
const ITEMS: ReadonlyMap<string, McpItem> = new Map<string, McpItem>([
  ['vaulted', { command: 'tool', env: { TOKEN: ref('WORK_TOKEN'), MODE: 'fast', AUTH: `Bearer ${ref('WORK_KEY')}` } }],
  ['plain', { command: 'tool', env: { MODE: 'fast' } }],
]);

const partsFor = async (
  harness: string,
  envVariables: boolean,
  format: 'json' | 'none' = 'json',
): Promise<readonly LaunchPart[]> =>
  await new McpLaunchParts({
    client: 'fy',
    items: () => ITEMS,
    held: async () => new Set(),
    renewal: { refreshForLaunch: async () => {} },
    mcpFormat: () => (format === 'none' ? undefined : format),
    mcpEnvVariables: () => envVariables,
    layered: async () => new Set(ITEMS.keys()),
  }).parts(specFor(harness));

const config = (parts: readonly LaunchPart[], name: string): Record<string, unknown> =>
  (parts.find(part => part.kind === 'mcp' && part.name === name) as { config: Record<string, unknown> }).config;

describe('a stdio server whose env names a Vault secret', () => {
  test('a harness that reads variables gets the variable in its file and the reference in the env part', async () => {
    const parts = await partsFor('kiro', true);
    const env = config(parts, 'vaulted').env as Record<string, string>;
    expect(env.MODE).toBe('fast');
    expect(env.TOKEN).toMatch(/^\$\{FY_MCPENV_[0-9A-F]{8}_TOKEN\}$/u);
    expect(env.AUTH).toMatch(/^\$\{FY_MCPENV_[0-9A-F]{8}_AUTH\}$/u);
    expect(JSON.stringify(config(parts, 'vaulted'))).not.toContain('secret:');
    const bound = parts.find(part => part.kind === 'env');
    expect(bound?.kind === 'env' && Object.values(bound.env).sort()).toEqual(
      [`Bearer ${ref('WORK_KEY')}`, ref('WORK_TOKEN')].sort(),
    );
    const names = bound?.kind === 'env' ? Object.keys(bound.env) : [];
    expect(names).toContain(env.TOKEN?.slice(2, -1) as string);
    expect(names.every(name => /^FY_MCPENV_[0-9A-F]{8}_[A-Z]+$/u.test(name))).toBe(true);
  });
  test('a server with no reference is untouched and binds nothing', async () => {
    const parts = await partsFor('kiro', true);
    expect(config(parts, 'plain')).toEqual({ command: 'tool', env: { MODE: 'fast' } });
  });
  test('any other harness keeps the reference as configured and gets no variable', async () => {
    const parts = await partsFor('claude-code', false);
    expect(config(parts, 'vaulted')).toEqual({
      command: 'tool',
      env: Object.fromEntries(Object.entries(ITEMS.get('vaulted')?.env ?? {})),
    });
    expect(parts.some(part => part.kind === 'env')).toBe(false);
  });
});

describe('which harnesses the MCP plugin serves', () => {
  test('a harness that declares no MCP document and no variable support gets no servers; one that declares a document is served, with its references kept', async () => {
    expect((await partsFor('copilot', false, 'none')).some(part => part.kind === 'mcp')).toBe(false);
    expect((await partsFor('copilot', false)).filter(part => part.kind === 'mcp')).toHaveLength(2);
    expect((await partsFor('kiro', true)).filter(part => part.kind === 'mcp')).toHaveLength(2);
  });
});
