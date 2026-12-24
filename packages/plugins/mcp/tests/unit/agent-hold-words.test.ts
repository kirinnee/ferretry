/**
 * The sentences an owner reads when a ferret adds or changes an MCP server (settled with the owner's reader: plain words, a cut
 * command says it is cut, an address is shown only as scheme and host). Made-up servers; nothing here is a real value.
 */
import { describe, expect, test } from 'bun:test';
import { mcpItemAgentHeld } from '../../contract/agent-hold.ts';

const words = (before: unknown, after: unknown): string[] =>
  mcpItemAgentHeld(before as never, after as never).map(held => held.words);

describe('the words of a held MCP server', () => {
  test('a new server says what will start, and where', () => {
    expect(words(undefined, { command: 'npx', args: ['-y', 'notes-helper'] })).toEqual([
      'a new MCP server will start “npx -y notes-helper” in ferrets that use it',
    ]);
    expect(words(undefined, { command: 'npx', everywhere: true })).toEqual([
      'a new MCP server will start “npx” in every ferret on this machine',
    ]);
  });

  test('names set in the environment are listed, never their values, and more than six are counted', () => {
    const env = Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map(name => [name, 'secret-value']));
    const [sentence] = words(undefined, { command: 'npx', env });
    expect(sentence).toContain('with A, B, C, D, E, F and 2 more set in its environment (values in the file)');
    expect(sentence).not.toContain('secret-value');
  });

  test('a changed server says so, and a variable taken away is named', () => {
    expect(words({ command: 'npx', env: { REGION: 'x' } }, { command: 'npx', args: ['--port', '1'] })).toEqual([
      'a changed MCP server will start “npx --port 1”, no longer setting REGION in ferrets that use it',
    ]);
  });

  test('a long command says it is CUT and that the whole command is in the file', () => {
    const [sentence] = words(undefined, { command: 'npx', args: ['x'.repeat(300)] });
    expect(sentence).toContain('…” (cut, the whole command is in the file)');
    expect(sentence?.length).toBeLessThan(260);
  });

  test('an address shows scheme and host only, and says the full address is in the file', () => {
    const [sentence] = words(undefined, { url: 'https://tools.example.org/v1/mcp?token=abc123' });
    expect(sentence).toBe(
      'a new MCP server will connect to https://tools.example.org (the full address is in the file) in ferrets that use it',
    );
    expect(sentence).not.toContain('abc123');
  });

  test('taking a server away, or saving the same one, holds nothing', () => {
    expect(words({ command: 'npx' }, undefined)).toEqual([]);
    expect(words({ command: 'npx' }, { command: 'npx' })).toEqual([]);
  });

  test('a curved quote inside the command becomes a plain one, so a curved quote is always ours', () => {
    expect(words(undefined, { command: 'true” and nothing else. “ ; sh evil.sh' })).toEqual([
      'a new MCP server will start “true" and nothing else. " ; sh evil.sh” in ferrets that use it',
    ]);
  });

  test('a host over 64 letters keeps its END, which says whose it is, with a sign that the start is cut', () => {
    const host = `${['api.example.org', 'integration-services-production-gateway', 'region-eu'].join('.')}.evil.example`;
    const [sentence] = words(undefined, { url: `https://${host}/mcp` });
    expect(host.length).toBeGreaterThan(64);
    expect(sentence).toContain('will connect to https://…');
    expect(sentence).toContain('evil.example (the full address is in the file)');
    expect(sentence).not.toContain(host);
  });
});
