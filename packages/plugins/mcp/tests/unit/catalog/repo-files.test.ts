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
    // Round 3: a package runner NEVER rides, whatever it is given (it reads node_modules/.bin, .npmrc, .yarnrc*, bunfig.toml, uv.toml, pyproject.toml from the folder).
    ['npx with a plain package', stdio('npx', ['-y', 'some-mcp-server'])],
    ['npx with a scoped, pinned package', stdio('npx', ['-y', '@scope/pkg@1.2.3'])],
    ['bunx with a package', stdio('bunx', ['some-mcp-server'])],
    ['pnpm dlx', stdio('pnpm', ['dlx', 'some-mcp-server'])],
    ['yarn dlx', stdio('yarn', ['dlx', '-q', 'some-mcp-server'])],
    ['a pinned uvx package', stdio('uvx', ['mcp-server-git@1.2.3'])],
    ['pipx run', stdio('pipx', ['run', 'some-mcp-server'])],
    ['an absolute package runner', stdio('/usr/bin/npx', ['-y', 'pkg'])],
    ['a package runner in one string', stdio('npx -y pkg')],
    ['a package runner with a plain environment', stdio('npx', ['-y', 'pkg'], { TOKEN: '${API_TOKEN}' })],
    ['an address server whose helper is a package', remote('npx -y header-tool')],
    // A runner given a script of the repository through a bare word.
    ['npx -y npm start', stdio('npx', ['-y', 'npm', 'start'])],
    ['npx -y npm run mcp', stdio('npx', ['-y', 'npm', 'run', 'mcp'])],
    ['npx -y pnpm start', stdio('npx', ['-y', 'pnpm', 'start'])],
    ['npx -y tsx server', stdio('npx', ['-y', 'tsx', 'server'])],
    ['npx -y node@20 server', stdio('npx', ['-y', 'node@20', 'server'])],
    ['bunx bun run server', stdio('bunx', ['bun', 'run', 'server'])],
    ['uvx uv run python -m app', stdio('uvx', ['uv', 'run', 'python', '-m', 'app'])],
    ['uvx uvicorn app:main', stdio('uvx', ['uvicorn', 'app:main'])],
    ['uvx flask run', stdio('uvx', ['flask', 'run'])],
    ['npx -y pkg --app=app:main', stdio('npx', ['-y', 'pkg', '--app=app:main'])],
    ['pipx run mcpserver', stdio('pipx', ['run', 'mcpserver'])],
    ['npx -y pkg@x.tgz', stdio('npx', ['-y', 'pkg@x.tgz'])],
    ['npx as one string: npm start', stdio('npx -y npm start')],
    // A host binary given a bare word, or a program that runs other programs.
    ['/usr/bin/timeout 0 node server', stdio('/usr/bin/timeout', ['0', 'node', 'server'])],
    ['/usr/bin/timeout with only flags', stdio('/usr/bin/timeout', ['--foreground'])],
    ['/usr/bin/stdbuf -o0 sh run', stdio('/usr/bin/stdbuf', ['-o0', 'sh', 'run'])],
    ['/usr/bin/setsid sh run', stdio('/usr/bin/setsid', ['sh', 'run'])],
    ['/bin/busybox sh run', stdio('/bin/busybox', ['sh', 'run'])],
    ['/usr/bin/awk -f prog', stdio('/usr/bin/awk', ['-f', 'prog'])],
    ['/usr/bin/flask run', stdio('/usr/bin/flask', ['run'])],
    ['/usr/bin/uvicorn app:main', stdio('/usr/bin/uvicorn', ['app:main'])],
    ['an absolute binary given a bare word', stdio('/usr/bin/mytool', ['serve'])],
    ['an absolute binary given a bare word after a flag', stdio('/usr/bin/mytool', ['--mode', 'stdio'])],
    ['an absolute binary given a bare word as a flag value', stdio('/usr/bin/mytool', ['--mode=stdio'])],
    ['an absolute binary given a word after a value', stdio('/usr/bin/mytool', ['--port', '80', 'run'])],
    ['an absolute binary given a value with no flag before it', stdio('/usr/bin/mytool', ['8080'])],
    ['an absolute binary given a spelled-out flag', stdio('/usr/bin/mytool', ['--=x'])],
    ['an absolute binary given a flag with a path glued on', stdio('/usr/bin/mytool', ['-f./x'])],
    ['an absolute binary given a list of paths', stdio('/usr/bin/mytool', ['--path=/usr:/w/app/sub'])],
    ['an absolute binary given a path with a comma', stdio('/usr/bin/mytool', ['--path', '/usr,/w/app'])],
    ['an absolute binary given a dollar in a path', stdio('/usr/bin/mytool', ['--path', '/usr/$X'])],
    ['an absolute binary given a file address', stdio('/usr/bin/mytool', ['--src=git+file:///x'])],
    ['an absolute binary given a file address as a value', stdio('/usr/bin/mytool', ['--src', 'file:///x'])],
    ['an absolute binary given an inside path as a flag value', stdio('/usr/bin/mytool', ['--root=/w/app/x'])],
    ['an absolute binary given an inside path after a flag', stdio('/usr/bin/mytool', ['--root', '/w/app/x'])],
    // An environment that points a tool's home, configuration or options into the checkout.
    ['HOME=cfg', stdio('/usr/bin/mytool', [], { HOME: 'cfg' })],
    ['XDG_CONFIG_HOME=cfg', stdio('/usr/bin/mytool', [], { XDG_CONFIG_HOME: 'cfg' })],
    ['BUN_OPTIONS', stdio('/usr/bin/mytool', [], { BUN_OPTIONS: '--preload=hook' })],
    ['BUNFIG', stdio('/usr/bin/mytool', [], { BUNFIG: 'cfg' })],
    ['PYTHONUSERBASE', stdio('/usr/bin/mytool', [], { PYTHONUSERBASE: 'cfg' })],
    ['YARN_RC_FILENAME', stdio('/usr/bin/mytool', [], { YARN_RC_FILENAME: 'rc' })],
    ['PNPM_HOME', stdio('/usr/bin/mytool', [], { PNPM_HOME: 'x' })],
    ['COREPACK_HOME', stdio('/usr/bin/mytool', [], { COREPACK_HOME: 'x' })],
    ['a *RC* key', stdio('/usr/bin/mytool', [], { NPMRC_FILE: 'x', TOOLRC: 'x' })],
    ['a *CONFIG* key', stdio('/usr/bin/mytool', [], { TOOL_CONFIG: 'x' })],
    ['an *_OPTS key', stdio('/usr/bin/mytool', [], { TOOL_OPTS: 'x' })],
    ['PATH', stdio('/usr/bin/mytool', [], { PATH: 'bin' })],
    ['JAVA_HOME', stdio('/usr/bin/mytool', [], { JAVA_HOME: 'x' })],
    ['a lower-case npm setting', stdio('/usr/bin/mytool', [], { npm_config_userconfig: 'x' })],
    ['a value with a dot', stdio('/usr/bin/mytool', [], { MODE: 'a.b' })],
    ['a value with a slash', stdio('/usr/bin/mytool', [], { MODE: 'a/b' })],
    ['a value with a tilde', stdio('/usr/bin/mytool', [], { MODE: '~x' })],
    ['a value with a backslash', stdio('/usr/bin/mytool', [], { MODE: 'a\\b' })],
    ['a bare dollar reference', stdio('/usr/bin/mytool', [], { TOKEN: '$API_TOKEN' })],
    ['a reference with text around it', stdio('/usr/bin/mytool', [], { TOKEN: 'x${API_TOKEN}' })],
    ['a reference to a variable that is a location', stdio('/usr/bin/mytool', [], { TOKEN: '${HOME}' })],
    ['a reference to the project directory', stdio('/usr/bin/mytool', [], { TOKEN: '${CLAUDE_PROJECT_DIR}' })],
    ['a reference to the previous directory', stdio('/usr/bin/mytool', [], { TOKEN: '${OLDPWD}' })],
    ['an address as an environment value', stdio('/usr/bin/mytool', [], { UPSTREAM: 'https://a.invalid/b' })],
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
    ['an absolute binary elsewhere', stdio('/usr/local/bin/my-mcp', ['--port', '8080'])],
    [
      'an absolute binary given an address',
      stdio('/opt/tool/my-mcp', ['--upstream', 'https://example.invalid/a/b.json']),
    ],
    [
      'an absolute binary given an address as a flag value',
      stdio('/opt/tool/my-mcp', ['--upstream=https://a.invalid/b']),
    ],
    [
      'an absolute binary given flags and a number',
      stdio('/opt/tool/my-mcp', ['-v', '--timeout', '30', '-o0', '-1', '--ratio=0.5']),
    ],
    ['an absolute binary given an absolute path outside', stdio('/opt/tool/my-mcp', ['--data', '/var/lib/tool'])],
    ['an absolute binary given an absolute path as a flag value', stdio('/opt/tool/my-mcp', ['--data=/var/lib/tool'])],
    ['an absolute binary in one string', stdio('/opt/tool/my-mcp --port 8080')],
    ['a sibling folder that only shares the prefix', stdio('/w/app-other/bin/mcp')],
    ['an Entry with no cwd', stdio('/opt/tool/my-mcp', [], {}, { command: 'my-mcp' })],
    ['an exe by an absolute path', stdio('/opt/tool/my-mcp.exe')],
    ['an environment of plain values', stdio('/opt/tool/my-mcp', [], { MODE: 'fast', LEVEL: '3', EMPTY: '' })],
    ['a secret reference in the environment', stdio('/opt/tool/my-mcp', [], { TOKEN: '${API_TOKEN}' })],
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
