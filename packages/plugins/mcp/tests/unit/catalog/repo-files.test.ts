import { describe, expect, test } from 'bun:test';
import { isPlaceOnly } from '../../../daemon/lib/catalog/repo-files.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';

/** Only an address server rides; every stdio server is place-only (docs/mcp-scopes.md › Trust scopes › What rides). */

const stdio = (command: string, args: readonly string[] = [], env: Record<string, string> = {}, raw?: unknown) =>
  ({ name: 'x', transport: 'stdio', command, args, env, ...(raw === undefined ? {} : { raw }) }) as McpDeclaration;
const remote = (headersHelper?: string) =>
  ({
    name: 'x',
    transport: 'http',
    url: 'https://mcp.example.invalid/mcp',
    headers: {},
    ...(headersHelper === undefined ? {} : { headersHelper }),
  }) as McpDeclaration;

describe('a stdio server is place-only, however it is spelled', () => {
  test.each<[string, McpDeclaration]>([
    // The measured bypasses of every syntax rule: the program starts in the checkout and reads its files.
    ['a package runner', stdio('npx', ['-y', 'pkg@1.0.0'])],
    ['a pinned package runner', stdio('bunx', ['pkg@1.2.3'])],
    ['a runner that reads uv.toml', stdio('uvx', ['pkg'])],
    ['a bun tool that reads bunfig.toml', stdio('/opt/tool/bun-tool', ['--serve'])],
    ['vim with -u 1 running ./1', stdio('/usr/bin/vim', ['-u', '1'])],
    ['getopt taking -vimrc as a value', stdio('/usr/bin/getopt', ['-vimrc', 'x'])],
    ['nodejs22 past an exact-name list', stdio('/usr/bin/nodejs22', ['--serve'])],
    ['ruby3.2 past an exact-name list', stdio('/usr/bin/ruby3.2', ['--serve'])],
    ['an absolute host binary with flags only', stdio('/usr/local/bin/my-mcp', ['--port', '8080'])],
    ['an absolute host binary with a plain environment', stdio('/opt/tool/my-mcp', [], { MODE: 'fast' })],
    ['an absolute host binary with a secret reference', stdio('/opt/tool/my-mcp', [], { TOKEN: '${API_TOKEN}' })],
    ['a program on PATH', stdio('my-mcp', ['--serve'])],
    ['a relative program', stdio('./bin/mcp')],
    ['an interpreter and a script', stdio('node', ['mcp/server.js'])],
    ['a Codex entry with a cwd', stdio('/opt/tool/my-mcp', [], {}, { command: 'my-mcp', cwd: 'sub' })],
  ])('%s', (_label, declaration) => {
    expect(isPlaceOnly(declaration)).toBe(true);
  });

  test('an address server with a helper command is place-only: the helper runs in the folder', () => {
    expect(isPlaceOnly(remote('/usr/local/bin/make-headers --all'))).toBe(true);
  });
});

describe('an address server may ride', () => {
  test.each<[string, McpDeclaration]>([
    ['an http server', remote()],
    ['an sse server', { ...remote(), transport: 'sse' } as McpDeclaration],
  ])('%s', (_label, declaration) => {
    expect(isPlaceOnly(declaration)).toBe(false);
  });
});
