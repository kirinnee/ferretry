import { describe, expect, test } from 'bun:test';
import { mcpServerAddress } from '../../src/index.ts';

describe('mcpServerAddress', () => {
  test('lower-cases the scheme and host, drops a default port and the fragment', () => {
    expect(mcpServerAddress('HTTPS://MCP.Example.com:443/v1/mcp#part')).toBe('https://mcp.example.com/v1/mcp');
    expect(mcpServerAddress('http://localhost:80')).toBe('http://localhost/');
  });

  test('keeps the path and query exactly, so a / at the end is another server', () => {
    expect(mcpServerAddress('https://mcp.example.com/mcp/')).toBe('https://mcp.example.com/mcp/');
    expect(mcpServerAddress('https://mcp.example.com/mcp/')).not.toBe(mcpServerAddress('https://mcp.example.com/mcp'));
    expect(mcpServerAddress('https://mcp.example.com/Mcp?a=B/')).toBe('https://mcp.example.com/Mcp?a=B/');
    expect(mcpServerAddress('https://mcp.example.com:8443/mcp')).toBe('https://mcp.example.com:8443/mcp');
  });

  test('reads a bare host and a host with a / as one address', () => {
    expect(mcpServerAddress('https://mcp.example.com')).toBe(mcpServerAddress('https://mcp.example.com/'));
  });

  test('refuses text that is not an address', () => {
    expect(() => mcpServerAddress('not an address')).toThrow();
  });
});
