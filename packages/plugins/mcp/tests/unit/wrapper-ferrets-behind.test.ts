import { describe, expect, test } from 'bun:test';
import { MCP_WRAPPER_GRANT_END_BOUND_MS, MCP_WRAPPER_SWEEP_MS, McpFerretsBehind } from '../../contract/index.ts';
import manifest from '../../manifest.ts';

describe('McpFerretsBehind and the grant timing constants', () => {
  test('the event is published by MCP and carries names and ids only', () => {
    expect(manifest.data.publishes.map(event => event.name)).toContain('mcp.ferrets-behind');
    expect(McpFerretsBehind.name).toBe('mcp.ferrets-behind');
    expect(McpFerretsBehind.schema.safeParse({ server: 'linear', reason: 'signed-in', ferrets: ['f1'] }).success).toBe(
      true,
    );
  });

  test('an empty list, an unknown reason and an extra key (a token, an address) are refused', () => {
    expect(McpFerretsBehind.schema.safeParse({ server: 'linear', reason: 'moved', ferrets: [] }).success).toBe(false);
    expect(McpFerretsBehind.schema.safeParse({ server: 'linear', reason: 'whim', ferrets: ['f1'] }).success).toBe(
      false,
    );
    expect(
      McpFerretsBehind.schema.safeParse({
        server: 'linear',
        reason: 'moved',
        ferrets: ['f1'],
        url: 'http://127.0.0.1:1/w/x',
      }).success,
    ).toBe(false);
  });

  test('a grant ends within two sweeps of a miss', () => {
    expect(MCP_WRAPPER_SWEEP_MS).toBe(30_000);
    expect(MCP_WRAPPER_GRANT_END_BOUND_MS).toBe(60_000);
    expect(MCP_WRAPPER_GRANT_END_BOUND_MS).toBeGreaterThanOrEqual(2 * MCP_WRAPPER_SWEEP_MS);
  });
});
