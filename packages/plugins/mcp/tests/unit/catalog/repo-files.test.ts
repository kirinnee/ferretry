import { describe, expect, test } from 'bun:test';
import { isPlaceOnly } from '../../../daemon/lib/catalog/repo-files.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';

/** Which definitions may ride: an ALLOW-list, so everything else is place-only (docs/mcp-scopes.md › Trust scopes › A server that runs a repository file). */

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

describe('a definition that is place-only', () => {
  test.each<[string, McpDeclaration]>([
    // The measured bypasses of the old deny-list.
    ['docker compose run', stdio('docker', ['compose', 'run', '--rm', '-T', 'mcp'])],
    ['nix run', stdio('nix', ['run'])],
    ['nix develop -c', stdio('nix', ['develop', '-c', 'mcp'])],
    ['mise run', stdio('mise', ['run'])],
    ['pdm run', stdio('pdm', ['run', 'mcp'])],
    ['hatch run', stdio('hatch', ['run', 'mcp'])],
    ['rake', stdio('rake')],
    ['swift run', stdio('swift', ['run'])],
    ['zig build run', stdio('zig', ['build', 'run'])],
    ['clj -M:mcp', stdio('clj', ['-M:mcp'])],
    ['an absolute docker compose', stdio('/usr/bin/docker', ['compose', 'run', 'mcp'])],
    ['a program through /proc/self/cwd', stdio('/proc/self/cwd/bin/mcp')],
    ['a program in /tmp', stdio('/tmp/mcp')],
    ['a program in /dev', stdio('/dev/shm/mcp')],
    ['a docker bind of the working directory', stdio('docker', ['run', '-v', '${PWD}:/w', 'img', '/w/srv'])],
    ['an absolute binary given ${PWD}', stdio('/usr/bin/mcp', ['--root=${PWD}'])],
    ['uvx with PYTHONPATH', stdio('uvx', ['pkg'], { PYTHONPATH: 'src' })],
    ['npx with NODE_OPTIONS', stdio('npx', ['-y', 'pkg'], { NODE_OPTIONS: '--require=hook' })],
    ['an absolute binary with LD_PRELOAD', stdio('/usr/bin/mcp', [], { LD_PRELOAD: 'x' })],
    ['an environment of git settings', stdio('/usr/bin/mcp', [], { GIT_DIR: 'x' })],
    ['an npm setting', stdio('npx', ['pkg'], { npm_config_prefix: 'x' })],
    ['a uv setting', stdio('uvx', ['pkg'], { UV_PROJECT: 'x' })],
    ['a DYLD setting', stdio('/usr/bin/mcp', [], { DYLD_INSERT_LIBRARIES: 'x' })],
    // What names a file of the repository.
    ['an interpreter and a relative script', stdio('node', ['mcp/server.js'])],
    ['an interpreter alone', stdio('python3')],
    ['an absolute interpreter alone', stdio('/usr/bin/python3', ['-m', 'srv'])],
    ['a runner', stdio('uv', ['run', 'server.py'])],
    ['npm scripts', stdio('npm', ['start'])],
    ['a shell', stdio('/bin/bash', ['-c', 'echo'])],
    ['a program given as a relative path', stdio('./bin/mcp')],
    ['a program in a folder', stdio('bin/mcp')],
    ['a program that is a bare name on PATH', stdio('my-mcp', ['--serve'])],
    ['a program that is a bare file name', stdio('server.py')],
    ['a program inside the repository by its absolute path', stdio('/w/app/bin/mcp')],
    ['a program in the repository root itself', stdio('/w/app')],
    ['an absolute binary given a relative path', stdio('/usr/bin/mytool', ['--config', 'conf/tool.json'])],
    ['an absolute binary given a flag value that is a path', stdio('/usr/bin/mytool', ['--config=./tool.json'])],
    ['an absolute binary given the repository itself', stdio('/usr/bin/mytool', ['.'])],
    ['an absolute binary given its parent', stdio('/usr/bin/mytool', ['..'])],
    ['an absolute binary given a home path', stdio('/usr/bin/mytool', ['~/x'])],
    ['an absolute binary given a file name', stdio('/usr/bin/mytool', ['tool.json'])],
    ['an absolute binary given a path inside', stdio('/usr/bin/mytool', ['--root', 'a:/w/app/sub'])],
    ['an absolute binary given a Windows path', stdio('/usr/bin/mytool', ['C:\\x'])],
    ['an absolute binary given a file address', stdio('/usr/bin/mytool', ['file:///w/app/x'])],
    ['a dollar in an absolute binary', stdio('/usr/$X/mcp')],
    ['a package runner given a local file', stdio('npx', ['-y', './tools/mcp.js'])],
    ['a package runner given a bare file name', stdio('uvx', ['server.py'])],
    ['a package named like a file', stdio('npx', ['-y', 'server.py'])],
    ['a package that is a path', stdio('npx', ['-y', 'a/b/c'])],
    ['a package from a local source', stdio('npx', ['pkg@file:../x'])],
    ['a package from a git source', stdio('uvx', ['pkg@github:o/r'])],
    ['no package at all', stdio('npx', ['-y'])],
    ['a package runner with a flag that loads code', stdio('npx', ['-p', 'pkg', 'bin'])],
    ['a package runner with --prefix', stdio('npx', ['--prefix', 'x', 'pkg'])],
    ['uvx --from a path', stdio('uvx', ['--from', './x', 'pkg'])],
    ['uvx --with-editable', stdio('uvx', ['--with-editable', 'x', 'pkg'])],
    ['a package given --require', stdio('npx', ['pkg', '--require', 'hook'])],
    ['a package given --import=', stdio('npx', ['pkg', '--import=hook'])],
    ['a package given --loader', stdio('bunx', ['pkg', '--loader', 'hook'])],
    ['a package given a path', stdio('npx', ['pkg', 'conf/x'])],
    ['a package given a dollar', stdio('npx', ['pkg', '$HOME'])],
    ['a package given a hidden file', stdio('npx', ['pkg', '.env'])],
    ['pnpm without dlx', stdio('pnpm', ['pkg'])],
    ['pnpm dlx with an unknown flag', stdio('pnpm', ['dlx', '--dir', 'x', 'pkg'])],
    ['pipx without run', stdio('pipx', ['install', 'pkg'])],
    ['a package runner by a relative path', stdio('./bin/npx', ['pkg'])],
    ['a package runner inside the repository', stdio('/w/app/node_modules/.bin/npx', ['pkg'])],
    ['a package runner by a dollar path', stdio('/usr/$X/npx', ['pkg'])],
    ['an environment value that is a path', stdio('/usr/bin/mytool', [], { MODE: './hook.js' })],
    ['an environment value naming the working directory', stdio('/usr/bin/mytool', [], { ROOT: '${PWD}' })],
    ['an environment value with a dollar in text', stdio('/usr/bin/mytool', [], { X: 'a$B' })],
    ['a command line in one string', stdio('node mcp/server.js')],
    ['an empty command', stdio(' ')],
    ['a Codex cwd', stdio('/usr/bin/mytool', [], {}, { command: 'mytool', cwd: 'tools' })],
    ['a headers command that is a script', remote('./headers.sh')],
    ['a headers command run by a shell', remote('sh -c make-headers')],
    ['a headers command on PATH', remote('make-headers --all')],
    ['a Codex cwd on an address server', remote(undefined, { cwd: 'x' })],
  ])('%s', (_label, declaration) => {
    expect(isPlaceOnly(declaration, ROOT)).toBe(true);
  });

  test('a symlinked spelling of an in-repo absolute path', () => {
    // The folder is named /w/link/app; git says its real top is /real/app.
    expect(isPlaceOnly(stdio('/real/app/bin/mcp'), '/w/link/app', '/real/app')).toBe(true);
    expect(isPlaceOnly(stdio('/usr/bin/mcp', ['--root', '/real/app/x']), '/w/link/app', '/real/app')).toBe(true);
    expect(isPlaceOnly(stdio('/w/link/app/bin/mcp'), '/w/link/app', '/real/app')).toBe(true);
  });

  test('a program under the home of a checkout that sits in a home', () => {
    expect(isPlaceOnly(stdio('/Users/me/bin/mcp'), '/Users/me/code/app')).toBe(true);
    expect(isPlaceOnly(stdio('/root/bin/mcp'), '/root/app')).toBe(true);
    expect(isPlaceOnly(stdio('/home/me/bin/mcp'), '/home/me/ws/app')).toBe(true);
    expect(isPlaceOnly(stdio('/home/other/bin/mcp'), '/home/me/ws/app')).toBe(false);
  });

  test('a repository that is the filesystem root holds everything', () => {
    expect(isPlaceOnly(stdio('/usr/bin/mcp'), '/')).toBe(true);
  });
});

describe('a definition that may ride', () => {
  test.each<[string, McpDeclaration]>([
    ['an address server', remote()],
    ['an address server with an absolute helper outside', remote('/usr/local/bin/make-headers --all')],
    ['an address server with a package helper', remote('npx -y header-tool')],
    ['npx with a plain package', stdio('npx', ['-y', 'some-mcp-server'])],
    ['npx with a scoped package and a version', stdio('npx', ['-y', '@scope/pkg@1.2.3'])],
    ['bunx with a package', stdio('bunx', ['some-mcp-server'])],
    ['pnpm dlx', stdio('pnpm', ['dlx', 'some-mcp-server'])],
    ['yarn dlx', stdio('yarn', ['dlx', '-q', 'some-mcp-server'])],
    ['a pinned uvx package', stdio('uvx', ['mcp-server-git@1.2.3'])],
    ['uvx with a version range', stdio('uvx', ['mcp-server-git==1.2.3'])],
    ['pipx run', stdio('pipx', ['run', 'some-mcp-server'])],
    [
      'a package given plain arguments and an address',
      stdio('npx', ['-y', 'pkg', '--port', '8080', 'https://x.invalid/a/b.json']),
    ],
    ['an absolute package runner', stdio('/usr/bin/npx', ['-y', 'pkg'])],
    ['a command line in one string', stdio('npx -y pkg')],
    ['a package with a secret reference in the environment', stdio('npx', ['-y', 'pkg'], { TOKEN: '${API_TOKEN}' })],
    ['a bare secret reference', stdio('npx', ['-y', 'pkg'], { TOKEN: '$API_TOKEN' })],
    ['a reference to the home variable', stdio('npx', ['-y', 'pkg'], { LINT_HOME: '${HOME}' })],
    [
      'an environment of plain values',
      stdio('npx', ['-y', 'pkg'], { MODE: 'fast', LEVEL: '3', ADDR: 'https://a.invalid/b' }),
    ],
    ['an empty environment value', stdio('npx', ['-y', 'pkg'], { MODE: '' })],
    ['an absolute binary elsewhere', stdio('/usr/local/bin/my-mcp', ['--port', '8080'])],
    [
      'an absolute binary given an address',
      stdio('/opt/tool/my-mcp', ['--upstream', 'https://example.invalid/a/b.json']),
    ],
    ['an absolute binary given flags and a number', stdio('/opt/tool/my-mcp', ['-v', '--timeout', '30'])],
    ['an absolute binary given an absolute path outside', stdio('/opt/tool/my-mcp', ['--data', '/var/lib/tool'])],
    ['a sibling folder that only shares the prefix', stdio('/w/app-other/bin/mcp')],
    ['an Entry with no cwd', stdio('/opt/tool/my-mcp', [], {}, { command: 'my-mcp' })],
    ['an exe by an absolute path', stdio('/opt/tool/my-mcp.exe')],
  ])('%s', (_label, declaration) => {
    expect(isPlaceOnly(declaration, ROOT)).toBe(false);
  });

  test('a root with a trailing slash is the same root', () => {
    expect(isPlaceOnly(stdio('/w/app/bin/mcp'), `${ROOT}/`)).toBe(true);
    expect(isPlaceOnly(stdio('/w/other/bin/mcp'), `${ROOT}/`)).toBe(false);
  });

  test('a folder git does not know is judged by its name alone', () => {
    expect(isPlaceOnly(stdio('/opt/tool/my-mcp'), '/w/app', undefined)).toBe(false);
  });
});
