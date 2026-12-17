import { describe, expect, test } from 'bun:test';
import { runsRepoFile } from '../../../daemon/lib/catalog/repo-files.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';

/** Which definitions name a file of the repository (docs/mcp-scopes.md › Trust scopes › A server that runs a repository file). */

const ROOT = '/w/app';
const stdio = (command: string, args: readonly string[] = [], env: Record<string, string> = {}, raw?: unknown) =>
  ({ name: 'x', transport: 'stdio', command, args, env, ...(raw === undefined ? {} : { raw }) }) as McpDeclaration;
const remote = (headersHelper?: string, raw?: unknown) =>
  ({
    name: 'x',
    transport: 'http',
    url: 'https://mcp.example.invalid/mcp',
    headers: {},
    ...(headersHelper === undefined ? {} : { headersHelper }),
    ...(raw === undefined ? {} : { raw }),
  }) as McpDeclaration;

describe('a definition that runs a file of the repository', () => {
  test.each<[string, McpDeclaration]>([
    ['an interpreter and a relative script', stdio('node', ['mcp/server.js'])],
    ["an interpreter alone (what it runs is the repository's)", stdio('python3')],
    ['a runner', stdio('uv', ['run', 'server.py'])],
    ['npm scripts', stdio('npm', ['start'])],
    ['a shell', stdio('/bin/bash', ['-c', 'echo'])],
    ['a program given as a relative path', stdio('./bin/mcp')],
    ['a program in a folder', stdio('bin/mcp')],
    ['a program that is a bare file name', stdio('server.py')],
    ['a program inside the repository by its absolute path', stdio('/w/app/bin/mcp')],
    ['a program in the repository root itself', stdio('/w/app')],
    ['a bare tool given a relative path', stdio('mytool', ['--config', 'conf/tool.json'])],
    ['a bare tool given a flag value that is a path', stdio('mytool', ['--config=./tool.json'])],
    ['a bare tool given the repository itself', stdio('mytool', ['.'])],
    ['a bare tool given its parent', stdio('mytool', ['..'])],
    ['a home path', stdio('mytool', ['~/x'])],
    ['a file inside a mount', stdio('docker', ['run', '-v', '.:/w', 'img'])],
    ['an absolute path inside, after a colon', stdio('mytool', ['--root', 'a:/w/app/sub'])],
    ['a fetcher given a local file', stdio('npx', ['-y', './tools/mcp.js'])],
    ['a fetcher given a bare file name', stdio('uvx', ['server.py'])],
    ['an environment value that is a path', stdio('mytool', [], { NODE_OPTIONS: '--require ./hook.js' })],
    ['a command line in one string', stdio('node mcp/server.js')],
    ['a Codex cwd', stdio('mytool', [], {}, { command: 'mytool', cwd: 'tools' })],
    ['a headers command that is a script', remote('./headers.sh')],
    ['a headers command run by a shell', remote('sh -c make-headers')],
  ])('%s', (_label, declaration) => {
    expect(runsRepoFile(declaration, ROOT)).toBe(true);
  });
});

describe('a definition that names no file of the repository', () => {
  test.each<[string, McpDeclaration]>([
    ['a program on PATH', stdio('my-mcp', ['--serve'])],
    ['a program by an absolute path elsewhere', stdio('/usr/local/bin/my-mcp', ['--port', '8080'])],
    ['a sibling folder that only shares the prefix', stdio('/w/app-other/bin/mcp')],
    ['a package fetched by name', stdio('npx', ['-y', 'some-mcp-server'])],
    ['a scoped package with a version', stdio('npx', ['-y', '@scope/pkg@1.2.3'])],
    ['a pinned package', stdio('uvx', ['mcp-server-git@1.2.3'])],
    ['an address in an argument', stdio('my-mcp', ['--upstream', 'https://example.invalid/a/b.json'])],
    ['flags and a number', stdio('my-mcp', ['-v', '--timeout', '30'])],
    ['an empty command', stdio(' ')],
    ['an environment of plain values', stdio('my-mcp', [], { MODE: 'fast', LEVEL: '3' })],
    ['an entry with no cwd', stdio('my-mcp', [], {}, { command: 'my-mcp' })],
    ['an address server', remote()],
    ['an address server with a helper on PATH', remote('make-headers --all')],
    ['a root with a trailing slash is the same root', stdio('/w/other/bin/mcp')],
  ])('%s', (_label, declaration) => {
    expect(runsRepoFile(declaration, `${ROOT}/`)).toBe(false);
  });

  test('a root with a trailing slash still finds a program inside it', () => {
    expect(runsRepoFile(stdio('/w/app/bin/mcp'), `${ROOT}/`)).toBe(true);
  });
});
