import { describe, expect, test } from 'bun:test';
import type { SendableApi } from '@ferretry/kernel/contract/bus';
import {
  type McpTailApi,
  McpTailEventSchema,
  McpTailExitSchema,
  McpTailKillSchema,
  McpTailSendSchema,
  McpTailStartSchema,
} from '../../contract/index.ts';

// The bus refuses an API that could carry an unsendable value: this line fails to compile if it ever could.
const sendable: SendableApi<McpTailApi> extends never ? false : true = true;

describe('the Tail-host wrapper contract', () => {
  test('the API is one the bus can carry', () => {
    expect(sendable).toBe(true);
  });

  test('a wrapper name is a short plain word', () => {
    expect(McpTailStartSchema.safeParse({ wrapper: 'MCP_LINEAR_ACCESS.1' }).success).toBe(true);
    for (const wrapper of ['', 'has space', '../up', 'x'.repeat(97)])
      expect(McpTailStartSchema.safeParse({ wrapper }).success).toBe(false);
    expect(McpTailKillSchema.safeParse({ wrapper: 'a', extra: 1 }).success).toBe(false);
  });

  test('a command is the wrapper own command and nothing else', () => {
    const wrapper = 'w1';
    expect(McpTailSendSchema.safeParse({ wrapper, command: { type: 'token', token: 't' } }).success).toBe(true);
    expect(McpTailSendSchema.safeParse({ wrapper, command: { type: 'nope' } }).success).toBe(false);
  });

  test('an event and an exit name their wrapper', () => {
    expect(McpTailEventSchema.safeParse({ wrapper: 'w1', event: { type: 'ready', port: 8080 } }).success).toBe(true);
    expect(McpTailEventSchema.safeParse({ wrapper: 'w1', event: { type: 'renew', reason: 'ahead' } }).success).toBe(
      true,
    );
    expect(McpTailEventSchema.safeParse({ event: { type: 'ready', port: 1 } }).success).toBe(false);
    expect(McpTailExitSchema.safeParse({ wrapper: 'w1', code: null }).success).toBe(true);
    expect(McpTailExitSchema.safeParse({ wrapper: 'w1', code: 1.5 }).success).toBe(false);
  });
});
