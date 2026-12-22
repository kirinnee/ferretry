import { describe, expect, test } from 'bun:test';
import { MCP_WRAPPER_CONFIG, McpWrappersConfigSchema } from '../../contract/index.ts';
import manifest from '../../manifest.ts';

/** `config/mcp-wrappers.yaml`: where the wrappers listen, and the gateway's off switch. */

const on = McpWrappersConfigSchema.parse({});
const off = McpWrappersConfigSchema.parse({ enabled: false });
const loosens = MCP_WRAPPER_CONFIG.loosens as (before: typeof on | undefined, after: typeof on) => readonly string[];

describe('the gateway’s off switch', () => {
  test('is on by default, and `enabled` is the only key added to the address', () => {
    expect(on).toEqual({ host: '127.0.0.1', port: 0, enabled: true });
    expect(McpWrappersConfigSchema.safeParse({ enabled: 'no' }).success).toBe(false);
    expect(McpWrappersConfigSchema.safeParse({ other: 1 }).success).toBe(false);
  });

  test('turning it OFF is a loosening that waits for the owner, from a file that was never written too', () => {
    expect(loosens(on, off)).toEqual([
      'Signed-in MCP servers reach new ferrets as a token in their environment again, not through a wrapper.',
    ]);
    expect(loosens(undefined, off)).toHaveLength(1);
  });

  test('turning it on, leaving it off or changing nothing is not a loosening', () => {
    expect(loosens(off, on)).toEqual([]);
    expect(loosens(off, off)).toEqual([]);
    expect(loosens(on, on)).toEqual([]);
    expect(loosens(undefined, on)).toEqual([]);
  });

  test('a host beyond loopback is still a loosening of its own, and both can be said at once', () => {
    const open = McpWrappersConfigSchema.parse({ host: '0.0.0.0', enabled: false });
    expect(loosens(on, open)).toHaveLength(2);
    expect(loosens(on, McpWrappersConfigSchema.parse({ host: '0.0.0.0' }))).toEqual([
      'MCP server wrappers can be reached from other machines.',
    ]);
  });

  test('is declared by the manifest, on the configure axis', () => {
    expect(manifest.data.config).toContain(MCP_WRAPPER_CONFIG);
    expect(MCP_WRAPPER_CONFIG).toMatchObject({ file: 'mcp-wrappers.yaml', axis: 'configure' });
  });
});
