import { describe, expect, test } from 'bun:test';
import type { AcpMcpServer } from '@ferretry/core-ferrets/contract';
import { mcpRefusal, plainServers, wireServers } from '../../daemon/lib/mcp.ts';

const stdio = (env: Record<string, string> = {}, command = '/usr/bin/tool'): AcpMcpServer => ({
  name: 'files',
  command,
  args: ['--x'],
  env,
});
const http = (headers: Record<string, string> = {}, url = 'https://mcp.example/x'): AcpMcpServer => ({
  name: 'web',
  type: 'http',
  url,
  headers,
});

describe('the wire form of MCP servers', () => {
  test('env and headers become lists of name and value pairs', () => {
    expect(wireServers([stdio({ A: '1' }), http({ H: '2' })])).toEqual([
      { name: 'files', command: '/usr/bin/tool', args: ['--x'], env: [{ name: 'A', value: '1' }] },
      { type: 'http', name: 'web', url: 'https://mcp.example/x', headers: [{ name: 'H', value: '2' }] },
    ]);
  });
});

describe('what the agent is trusted to run', () => {
  test('an absolute command and an http(s) address pass', () => {
    expect(mcpRefusal([stdio(), http()])).toBeUndefined();
  });
  test('a relative command is refused', () => {
    expect(mcpRefusal([stdio({}, 'tool')])).toBe('an MCP server command must be an absolute path');
  });
  test('an address that is not http or https is refused', () => {
    expect(mcpRefusal([http({}, 'file:///etc/passwd')])).toBe('an MCP server address must be http or https');
  });
});

describe('the default way servers reach the agent', () => {
  test('exactly as given when nothing names a secret', () => {
    const servers = [stdio({ A: '1' }), http({ H: '2' })];
    expect(plainServers(servers)).toEqual({ ok: true, value: servers });
  });
  test('refused when a server is not trusted', () => {
    expect(plainServers([stdio({}, 'tool')]).ok).toBe(false);
  });
  test('refused when an env value or a header names a secret', () => {
    expect(plainServers([stdio({ TOKEN: '${secret:CANARY}' })]).ok).toBe(false);
    expect(plainServers([http({ Authorization: 'Bearer ${secret:CANARY}' })]).ok).toBe(false);
  });
});
