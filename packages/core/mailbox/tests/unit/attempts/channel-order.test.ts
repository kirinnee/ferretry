import { describe, expect, test } from 'bun:test';
import { channelOrder } from '../../../daemon/lib/attempts/index.ts';

describe('S-8 the channel order', () => {
  test('Claude and Kimi go through the MCP channel, then typing, whatever the runtime says', () => {
    for (const family of ['claude', 'kimi'] as const)
      for (const runtimeChannel of ['default', 'typed', 'protocol'] as const)
        expect(channelOrder({ family, runtimeChannel })).toEqual(['mcp-channel', 'typed']);
  });
  test('Codex goes app-server, then the queue, then typing; `typed` makes it just typing', () => {
    expect(channelOrder({ family: 'codex', runtimeChannel: 'default' })).toEqual([
      'app-server',
      'codex-queue',
      'typed',
    ]);
    expect(channelOrder({ family: 'codex', runtimeChannel: 'protocol' })).toEqual([
      'app-server',
      'codex-queue',
      'typed',
    ]);
    expect(channelOrder({ family: 'codex', runtimeChannel: 'typed' })).toEqual(['typed']);
  });
  test('an ACP agent goes ACP then typing where it has a terminal UI, and only ACP where it has none', () => {
    expect(channelOrder({ family: 'acp', runtimeChannel: 'default', hasTui: true })).toEqual(['acp', 'typed']);
    expect(channelOrder({ family: 'acp', runtimeChannel: 'typed', hasTui: true })).toEqual(['typed']);
    expect(channelOrder({ family: 'acp', runtimeChannel: 'typed' })).toEqual(['acp']);
    expect(channelOrder({ family: 'acp', runtimeChannel: 'default' })).toEqual(['acp']);
  });
  test('a channel that is down or off is skipped, a degraded one is not, and typing is never skipped (S-7)', () => {
    expect(
      channelOrder({
        family: 'codex',
        runtimeChannel: 'default',
        health: { 'app-server': 'down', 'codex-queue': 'off' },
      }),
    ).toEqual(['typed']);
    expect(
      channelOrder({ family: 'codex', runtimeChannel: 'default', health: { 'app-server': 'degraded', typed: 'down' } }),
    ).toEqual(['app-server', 'codex-queue', 'typed']);
  });
  test('typing is always the last channel of every order', () => {
    for (const family of ['claude', 'kimi', 'codex'] as const)
      expect(channelOrder({ family, runtimeChannel: 'default' }).at(-1)).toBe('typed');
  });
});
