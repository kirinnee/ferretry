import { describe, expect, test } from 'bun:test';
import {
  inPlaces,
  isPlaceOnly,
  MAX_VALUE_LENGTH,
  MAX_VALUE_SLASHES,
  repoPlaces,
} from '../../../daemon/lib/catalog/repo-files.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';

/**
 * What rides (docs/mcp-scopes.md › Trust scopes › What rides): an address server, and a stdio server that names nothing of
 * the repository — it is started in the neutral folder (`neutral-launch.test.ts` proves that with real tools). Everything that
 * names a path of the repository, sets a variable the launch owns, or is not a plain address is place-only.
 */

const PLACES = ['/ws/repo', '/ws/repo/.worktrees/a'];
const stdio = (command: string, args: readonly string[] = [], env: Record<string, string> = {}) =>
  ({ name: 'x', transport: 'stdio', command, args, env }) as McpDeclaration;
const remote = (url = 'https://mcp.example.invalid/mcp', headersHelper?: string) =>
  ({
    name: 'x',
    transport: 'http',
    url,
    headers: {},
    ...(headersHelper === undefined ? {} : { headersHelper }),
  }) as McpDeclaration;

describe('a stdio server that names nothing of the repository rides (it is started in the neutral folder)', () => {
  test.each<[string, McpDeclaration]>([
    ['a package runner', stdio('npx', ['-y', 'pkg@1.0.0'])],
    ['a scoped, pinned package', stdio('bunx', ['@scope/pkg@1.2.3', '--port', '3000'])],
    ['uvx', stdio('uvx', ['pkg'])],
    // Round 3/4 rows: in an empty folder a bare word, a number or a dash-led word names nothing.
    ['a bare word after the package (npx tsx server)', stdio('npx', ['-y', 'tsx', 'server'])],
    ['a number that is a file name (vim -u 1)', stdio('/usr/bin/vim', ['-Nes', '-u', '1'])],
    ['a word that begins with a dash (vim -u -vimrc)', stdio('/usr/bin/vim', ['-Nes', '-u', '-vimrc'])],
    ['a versioned interpreter (nodejs22 --require=1)', stdio('/usr/bin/nodejs22', ['--require=1'])],
    ['a tool that reads bunfig.toml', stdio('/opt/tool/bun-tool', ['--serve', '--port', '3000'])],
    ['an absolute host binary with a plain environment', stdio('/opt/tool/my-mcp', [], { MODE: 'fast' })],
    ['an environment path that is relative (it resolves in the empty folder)', stdio('my-mcp', [], { LUA_PATH: '?' })],
    ['DENO_DIR and GCONV_PATH given a bare word', stdio('my-mcp', [], { DENO_DIR: 'dd', GCONV_PATH: 'g' })],
    ['an address inside an argument', stdio('my-mcp', ['--registry=https://registry.example.invalid/x/y'])],
    ['a git address over the network', stdio('uvx', ['--from', 'git+https://github.com/o/r.git', 'pkg'])],
    ['a host program whose path only starts like /proc', stdio('/opt/procure/mcp')],
    ['an attached short option holding a remote URL', stdio('runner', ['-phttps://registry.example.invalid/pkg'])],
    ['a combined short option holding a scoped package', stdio('runner', ['-yp@scope/pkg@1'])],
    ['a short pinned package option', stdio('runner', ['-pserve@14.2.4'])],
    ['a short dotted package option', stdio('runner', ['-psocket.io'])],
    ['a combined dotted package option', stdio('runner', ['-ypsocket.io'])],
    ['a combined pinned package option', stdio('runner', ['-ypserve@14.2.4'])],
    ['an encoded attached remote source', stdio('runner', ['-yphttps%3A%2F%2Fexample.invalid%2Fpkg'])],
    ['an encoded attached scoped package', stdio('runner', ['-yp%40scope%2Fpkg%401.2.3'])],
    ['a named Python remote source', stdio('runner', ['--spec', 'pkg @ git+https://example.invalid/org/pkg.git'])],
    [
      'a named Python source with extras',
      stdio('runner', ['--spec', 'pkg[extra,other] @ git+https://example.invalid/org/pkg.git']),
    ],
    ['a named npm remote source', stdio('runner', ['-p', 'pkg@https://example.invalid/pkg.tgz'])],
    ['a combined named scoped remote source', stdio('runner', ['-yp@scope/pkg@https://example.invalid/pkg.tgz'])],
    ['literal percent text in a non-argument environment value', stdio('runner', [], { PROGRESS: '100%' })],
  ])('%s', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(false);
  });
});

describe('a stdio server that needs the checkout is place-only', () => {
  test.each([
    'file:%2E%2E/pkg',
    'file:x',
    'git+file:x',
    'pkg@file:pkg',
    '@scope/pkg@file:pkg',
    '@scope/pkg@git+file:pkg',
    '@scope/pkg@file:name@local',
    'pkg@source.tgz',
    '@scope/pkg@source.tgz',
    './pkg@https://example.invalid/pkg',
    '/opt/pkg@https://example.invalid/pkg',
    './pkg@scope/pkg@file:pkg',
    'git%2Bfile:%2F%2F%2Fws%2Frepo',
    'git+file:///ws/%72epo',
    'file:///opt/tool/pkg',
    'file:///opt/tool/pkg?key=remote',
    'git+file:///ws/%72epo#egg=pkg',
    '/ws/%72epo/run.js',
    '%2Fproc/self/cwd/run.js',
    '%7E/project/pkg',
    '~person',
    '%2E%2E/pkg',
    'file:%E0%A4%A',
  ])('extracts and decodes full local option values before classification: %s', value => {
    // Arrange: equal, space, short, long and combined-short forms all carry the same full value.
    const inputs = [
      [`--from=${value}`],
      ['--from', value],
      [`-p=${value}`],
      ['-p', value],
      [`-p${value}`],
      [`-yp${value}`],
      [`-y1p${value}`],
      [`-y?p${value}`],
      [`-yp=${value}`],
      ['-yp', value],
      ['--spec', value],
      [`--spec ${value}`],
      [`--spec="${value}"`],
    ];
    // Act / Assert.
    for (const args of inputs) expect(isPlaceOnly(stdio('runner', args), PLACES)).toBe(true);
  });

  test.each<[string, McpDeclaration]>([
    [
      'an absolute path option outside the repository',
      stdio('/usr/bin/my-mcp', ['--config', '/etc/my-mcp/config.json']),
    ],
    ['a chained file: address outside the repository', stdio('uvx', ['--from', 'git+file:///opt/tool/pkg', 'pkg'])],
    ['a relative program', stdio('./bin/mcp')],
    ['a relative program with a folder', stdio('bin/mcp')],
    ['a program that is a script file', stdio('server.js')],
    ['an interpreter and a script path', stdio('node', ['mcp/server.js'])],
    ['an interpreter and a script in the folder', stdio('node', ['server.js'])],
    ['a current-folder argument', stdio('npx', ['-y', '.'])],
    ['a parent-folder argument', stdio('npx', ['-y', '..'])],
    ['a hidden file', stdio('my-mcp', ['.env'])],
    ['a flag value that is a relative path', stdio('my-mcp', ['--config=conf/x'])],
    ['a local source within a package specification', stdio('runner', ['--spec', 'pkg @ git+file:x'])],
    ['an encoded option delimiter with a local source', stdio('runner', ['--from%3Dfile:x'])],
    ['a file: argument without a root', stdio('my-mcp', ['file:x'])],
    ['an absolute path in the repository', stdio('node', ['/ws/repo/server.js'])],
    ['an absolute path in a worktree of it', stdio('my-mcp', ['--config', '/ws/repo/.worktrees/a/x.json'])],
    ['an absolute path through ..', stdio('my-mcp', ['--config', '/etc/../ws/repo/x'])],
    ['an absolute path in a flag value', stdio('my-mcp', ['--config=/ws/repo/x'])],
    ['an absolute path in a list', stdio('my-mcp', ['--path=/usr/lib:/ws/repo/lib'])],
    ['a file: URL into the repository', stdio('my-mcp', ['--from=file:///ws/repo/x'])],
    // A chained scheme is still a path (npx/uvx --from, pipx --spec, bunx): the repository's own run.js rode before.
    ['a git+file: word into the repository (npx --from)', stdio('npx', ['--from', 'git+file:///ws/repo', 'pkg'])],
    ['a git+file: word into a worktree of it', stdio('uvx', ['--from', 'git+file:///ws/repo/.worktrees/a#x', 'pkg'])],
    ['a pip+file: word, upper case, into the repository', stdio('pipx', ['run', '--spec', 'PIP+FILE:///ws/repo', 'p'])],
    ['a git+file: flag value into the repository', stdio('bunx', ['--from=git+file:///ws/repo', 'pkg'])],
    ['a file: URL percent-encoded into the repository', stdio('my-mcp', ['file:///ws/%72epo/x'])],
    ['a git+file: URL with an encoded .. into the repository', stdio('my-mcp', ['git+file:///etc/%2e%2e/ws/repo'])],
    ['a file: URL whose encoding cannot be read', stdio('my-mcp', ['file:///etc/%E0%A4%A'])],
    ['a file: URL with a host and no root', stdio('my-mcp', ['file://localhost/ws/repo'])],
    ['a git+file: word without a root', stdio('my-mcp', ['git+file:x'])],
    // /proc is the checkout seen through the process's own root and working folder.
    ['a /proc/self/root path into the repository', stdio('node', ['/proc/self/root/ws/repo/run.js'])],
    ['a /proc/self/cwd path', stdio('node', ['/proc/self/cwd/run.js'])],
    ['a /proc path of another process', stdio('node', ['/proc/1/root/ws/repo/x'])],
    ['a /proc path in a flag value', stdio('my-mcp', ['--config=/proc/self/cwd/x'])],
    ['a /proc path after ..', stdio('my-mcp', ['/ws/../proc/self/root/ws/repo/x'])],
    ['a /proc path as the program', stdio('/proc/self/exe')],
    ['the /proc folder itself', stdio('my-mcp', ['/proc'])],
    ['a file: URL into /proc', stdio('my-mcp', ['git+file:///proc/self/root/ws/repo'])],
    ['an environment value in /proc', stdio('my-mcp', [], { CONFIG: '/proc/self/cwd/c' })],
    ['a program that begins with a dash (it would read as an option)', stdio('-c')],
    ['an environment name that env would read as an option', stdio('my-mcp', [], { '-i': 'x' })],
    ['an environment name that is not a name', stdio('my-mcp', [], { 'A B': 'x' })],
    ['a program in the repository', stdio('/ws/repo/bin/mcp')],
    ['a variable the harness expands', stdio('my-mcp', ['${PWD}/x'])],
    ['a variable in the program', stdio('$HOME/bin/x')],
    ['a variable in the environment', stdio('my-mcp', [], { DIR: '${CLAUDE_PROJECT_DIR}' })],
    ['an empty program', stdio(' ')],
    ['an environment value that is a path in the repository', stdio('my-mcp', [], { CONFIG: '/ws/repo/c' })],
    ['an environment value that is a relative path', stdio('my-mcp', [], { CONFIG: 'conf/c' })],
    ['HOME set to a folder (HOME=cfg)', stdio('npx', ['-y', 'pkg'], { HOME: 'cfg' })],
    ['XDG_CONFIG_HOME set', stdio('npx', ['-y', 'pkg'], { XDG_CONFIG_HOME: '/etc/x' })],
    ['PATH set', stdio('my-mcp', [], { PATH: '/usr/bin' })],
    ['TMPDIR set', stdio('my-mcp', [], { TMPDIR: '/tmp' })],
  ])('%s', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(true);
  });
});

describe('round 4: a URL never makes the rest of a value safe', () => {
  test.each<[string, McpDeclaration]>([
    [
      'an npm package list: a URL, then a path of the repository',
      stdio('npx', ['--package=https://x.test/a.tgz,/ws/repo/pkg']),
    ],
    [
      'uvx --with: a URL, then a path (uv splits on commas)',
      stdio('uvx', ['--with', 'https://x.test/a.whl,/ws/repo/pkg', 'p']),
    ],
    ['uvx --with in one word, quoted', stdio('uvx', ['--with "https://x.test/a.whl,/ws/repo/pkg"', 'p'])],
    ['a URL, then a file: URL of the repository', stdio('runner', ['https://x.test/a,file:///ws/repo/pkg'])],
    ['a named URL source, then a path', stdio('runner', ['pkg@https://a.test/a,/ws/repo/x'])],
    [
      'a spaced named URL source, then a path after a semicolon',
      stdio('runner', ['pkg @ https://a.test/a ; /ws/repo']),
    ],
    ['a URL, then a path after a space', stdio('runner', ['https://a.test/a /ws/repo/x'])],
    ['a URL, then a relative path', stdio('runner', ['https://a.test/a,pkg/x'])],
    ['a link: source with slashes', stdio('runner', ['link:///ws/repo/x'])],
    ['a named link: source with many slashes', stdio('runner', ['pkg@link:////ws/repo/x'])],
    ['a link: source with a relative path', stdio('runner', ['link:../x'])],
    ['a portal: source', stdio('runner', ['portal:./x'])],
    ['a workspace: source', stdio('runner', ['pkg@workspace:*'])],
    ['an exec: source', stdio('runner', ['exec:./x'])],
    ['a link: source after a URL', stdio('runner', ['https://a.test/a,link:x'])],
    ['a URL whose host and path spell the repository', stdio('runner', ['--from=https://ws/repo/x.js'])],
    [
      'a URL whose path holds a doubled slash into the repository',
      stdio('runner', ['--require=https://x//ws/repo/x.js']),
    ],
    ['a URL with a colon list after it', stdio('runner', ['--from=https://x.test/a:/ws/repo/x'])],
    ['a URL with an empty port then a path', stdio('runner', ['https://x.test:/ws/repo/x'])],
    ['a URL with a bad port', stdio('runner', ['https://x.test:80:/y'])],
    ['an address scheme that is not a remote one', stdio('runner', ['--from=ftp://x.test/a'])],
    ['a socket address', stdio('runner', ['unix:///var/run/x.sock'])],
    ['an unparsable address', stdio('runner', ['https://'])],
    ['an address whose host is not a valid one', stdio('runner', ['--from=https://999.1.1.1/x'])],
    ['LD_PRELOAD that is a URL then a path', stdio('my-mcp', [], { LD_PRELOAD: 'https://x:/ws/repo/evil.so' })],
    ['NODE_PATH that is a URL then a path', stdio('my-mcp', [], { NODE_PATH: 'https://x:/ws/repo/node_modules' })],
    ['PYTHONPATH that is a URL then a path', stdio('my-mcp', [], { PYTHONPATH: 'https://x:/ws/repo' })],
    [
      'NODE_OPTIONS requiring a URL with the repository in its path',
      stdio('my-mcp', [], { NODE_OPTIONS: '--require=https://x//ws/repo/x.js' }),
    ],
    ['an environment list: a URL, a comma, a path', stdio('my-mcp', [], { PATHS: 'https://x.test/a,/ws/repo/x' })],
    ['a link: environment value', stdio('my-mcp', [], { SRC: 'link:///ws/repo/x' })],
  ])('%s is place-only', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(true);
  });

  test.each<[string, McpDeclaration]>([
    ['a single remote URL option', stdio('uvx', ['--with', 'https://x.test/a.whl', 'p'])],
    ['a list of remote URLs', stdio('uvx', ['--with', 'https://x.test/a.whl,https://y.test/b.whl', 'p'])],
    ['named remote sources in a list', stdio('runner', ['pkg@https://a.test/a.tgz,other@https://b.test/b.tgz'])],
    ['a remote URL with a port', stdio('runner', ['--registry=http://localhost:3000/x'])],
    ['an ssh git source', stdio('uvx', ['--from', 'git+ssh://git@github.com/o/r.git', 'p'])],
    ['an ssh source with a port', stdio('uvx', ['--from', 'ssh://git@example.invalid:2222/o/r.git', 'p'])],
    ['an address with an IPv6 host', stdio('runner', ['--registry=https://[::1]:8080/x'])],
    [
      'a remote URL with a fragment',
      stdio('uvx', ['--from', 'git+https://example.invalid/o/r.git#subdirectory=pkg', 'p']),
    ],
    [
      'a remote URL as an environment value',
      stdio('my-mcp', [], { NPM_CONFIG_REGISTRY: 'https://registry.example.invalid/' }),
    ],
    ['a remote URL list as an environment value', stdio('my-mcp', [], { URLS: 'https://a.test/x,https://b.test/y' })],
  ])('%s rides', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(false);
  });
});

describe('round 5: an absolute path is the checkout under another name unless it is plain and elsewhere', () => {
  test.each<[string, McpDeclaration]>([
    [
      'LD_PRELOAD through /dev/fd/.. into the root',
      stdio('my-mcp', [], { LD_PRELOAD: '/dev/fd/../root/ws/repo/evil.so' }),
    ],
    ['the program through /dev/fd/.. into the root', stdio('/dev/fd/../root/ws/repo/server.sh')],
    ['the program through /proc/self/root', stdio('/proc/self/root/ws/repo/server.sh')],
    [
      'an environment path through /proc/self/root',
      stdio('my-mcp', [], { LD_PRELOAD: '/proc/self/root/ws/repo/x.so' }),
    ],
    ['the program /dev/stdin', stdio('/dev/stdin')],
    ['an environment value /dev/stdout', stdio('my-mcp', [], { OUT: '/dev/stdout' })],
    ['an environment value /dev/stderr', stdio('my-mcp', [], { OUT: '/dev/stderr' })],
    ['an environment value /dev/fd/3', stdio('my-mcp', [], { SRC: '/dev/fd/3' })],
    ['any other name under /dev', stdio('my-mcp', [], { SRC: '/dev/null' })],
    ['the /dev folder itself', stdio('my-mcp', [], { SRC: '/dev' })],
    ['a doubled leading slash on the checkout', stdio('my-mcp', [], { LD_PRELOAD: '//ws/repo/evil.so' })],
    ['a doubled leading slash on the program', stdio('//ws/repo/server.sh')],
    ['a . segment in an environment path', stdio('my-mcp', [], { SRC: '/a/./b' })],
    ['a . segment in the program', stdio('/opt/./tool')],
    ['a .. segment in an environment path', stdio('my-mcp', [], { SRC: '/opt/x/../tool' })],
    ['a doubled slash inside the program', stdio('/opt//tool')],
    ['the checkout spelled inside a longer path (program)', stdio('/mnt/other/ws/repo/server.sh')],
    [
      'the checkout spelled inside a longer path (environment)',
      stdio('my-mcp', [], { LD_PRELOAD: '/mnt/x/ws/repo/e.so' }),
    ],
    ['a worktree place spelled inside a longer path', stdio('my-mcp', [], { SRC: '/mnt/ws/repo/.worktrees/a/x' })],
  ])('%s is place-only', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(true);
  });

  test.each<[string, McpDeclaration]>([
    ['a plain absolute program', stdio('/usr/bin/my-mcp')],
    ['a plain absolute environment path', stdio('my-mcp', [], { SRC: '/opt/lib/x.so' })],
    ['a path under a folder that only starts like /dev', stdio('/devtools/mcp')],
    ['a remote address with dev in its path', stdio('uvx', ['--from', 'https://example.invalid/dev/pkg.git', 'p'])],
  ])('%s rides', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(false);
  });

  test.each<[string, McpDeclaration]>([
    ['a URL then an absolute path behind a pipe', stdio('runner', ['https://x.test/a|/tmp/x'])],
    ['a URL then an absolute path behind a backtick', stdio('runner', ['https://x.test/a`/tmp/x'])],
    ['a URL then an absolute path behind a no-break space', stdio('runner', ['https://x.test/a\u00a0/tmp/x'])],
    ['a URL then an absolute path behind a line separator', stdio('runner', ['https://x.test/a\u2028/tmp/x'])],
    ['a URL then an absolute path behind a backslash', stdio('runner', ['https://x.test/a\\/tmp/x'])],
    ['an environment URL then a path behind a pipe', stdio('my-mcp', [], { SRC: 'https://x.test/a|/tmp/x' })],
  ])('%s is place-only', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(true);
  });
});

describe('round 6: a dash-led piece of a command or environment value can still carry the checkout', () => {
  test.each<[string, McpDeclaration]>([
    ['PERL5OPT -I<checkout>/lib -MEvil', stdio('perl', [], { PERL5OPT: '-I/ws/repo/lib -MEvil' })],
    ['RUBYOPT -r<checkout>/x', stdio('ruby', [], { RUBYOPT: '-r/ws/repo/x' })],
    ['-I through /dev/fd/.. into the root', stdio('perl', [], { PERL5OPT: '-I/dev/fd/../root/ws/repo/lib' })],
    ['-I with a doubled leading slash', stdio('perl', [], { PERL5OPT: '-I//ws/repo/lib' })],
    ['--opt=<checkout>/x', stdio('my-mcp', [], { OPTS: '--opt=/ws/repo/x' })],
    ['a worktree place after an attached flag', stdio('perl', [], { PERL5OPT: '-I/ws/repo/.worktrees/a/lib' })],
    ['an attached flag in the command itself', stdio('/usr/bin/perl-I/ws/repo/lib')],
    ['a place with a space in it, after a flag', stdio('perl', [], { PERL5OPT: '-I/ws/my repo/lib' })],
  ])('%s is place-only', (_label, declaration) => {
    const places = _label.includes('space') ? ['/ws/my repo'] : PLACES;
    expect(isPlaceOnly(declaration, places)).toBe(true);
  });

  test.each<[string, McpDeclaration]>([
    ['an attached flag with a plain path elsewhere', stdio('perl', [], { PERL5OPT: '-I/opt/perl/lib -MStrict' })],
    ['a flag with no path', stdio('my-mcp', [], { OPTS: '-Xmx512m --quiet' })],
  ])('%s rides', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(false);
  });
});

describe('round 6: case is folded when a place is compared (a case-insensitive disk spells one place many ways)', () => {
  test.each<[string, McpDeclaration]>([
    ['the program in another case', stdio('/WS/Repo/server.sh')],
    ['an environment path in another case', stdio('my-mcp', [], { SRC: '/Ws/REPO/x.so' })],
    [
      'the checkout in another case inside a longer path',
      stdio('my-mcp', [], { SRC: '/System/Volumes/Data/WS/repo/x' }),
    ],
    ['/PROC in another case', stdio('my-mcp', [], { SRC: '/PROC/self/cwd/x' })],
    ['/Dev in another case', stdio('my-mcp', [], { SRC: '/Dev/fd/3' })],
    ['a worktree place in another case', stdio('perl', [], { PERL5OPT: '-I/WS/Repo/.Worktrees/A/lib' })],
  ])('%s is place-only', (_label, declaration) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(true);
  });

  test('inPlaces folds case on both sides', () => {
    expect(inPlaces('/WS/Repo/x', ['/ws/repo'])).toBe(true);
    expect(inPlaces('/ws/repo/x', ['/WS/Repo'])).toBe(true);
    expect(inPlaces('/ws/repository/x', ['/WS/Repo'])).toBe(false);
  });
});

describe('an address server', () => {
  test.each<[string, McpDeclaration, boolean]>([
    ['an http server rides', remote(), false],
    ['an sse server rides', { ...remote(), transport: 'sse' } as McpDeclaration, false],
    ['an http address on loopback rides (a declared residual)', remote('http://localhost:3000/mcp'), false],
    [
      'a helper command makes it place-only: the helper runs in the folder',
      remote(undefined, '/bin/make-headers'),
      true,
    ],
    ['a file: address is place-only', remote('file:///ws/repo/socket'), true],
    ['a unix-socket address is place-only', remote('unix:///var/run/mcp.sock'), true],
    ['a ws address is place-only', remote('ws://localhost:3000/mcp'), true],
    ['an address that does not parse is place-only', remote('not an address'), true],
  ])('%s', (_label, declaration, placeOnly) => {
    expect(isPlaceOnly(declaration, PLACES)).toBe(placeOnly);
  });
});

describe('a huge value is place-only and never scanned (round 7; the time is tests/perf/catalog/repo-files.test.ts)', () => {
  test.each<[string, string]>([
    ['slashes', '/'.repeat(MAX_VALUE_SLASHES * 40)],
    ['a/ pairs', 'a/'.repeat(MAX_VALUE_LENGTH)],
  ])(
    'a value of %s far over the bounds is place-only as an environment value, an argument or a command',
    (_name, value) => {
      for (const declaration of [
        stdio('npx', ['pkg'], { K: value }),
        stdio('npx', [value]),
        stdio(`/usr/bin/${value}`),
      ])
        expect(isPlaceOnly(declaration, PLACES)).toBe(true);
    },
  );

  test('a value over the length bound, or over the slash bound, is place-only; a value just under both still classifies', () => {
    expect(isPlaceOnly(stdio('npx', ['pkg'], { K: 'x'.repeat(MAX_VALUE_LENGTH + 1) }), PLACES)).toBe(true);
    expect(isPlaceOnly(stdio('npx', ['pkg'], { K: 'x'.repeat(MAX_VALUE_LENGTH) }), PLACES)).toBe(false);
    expect(isPlaceOnly(stdio('npx', ['pkg'], { K: '/'.repeat(MAX_VALUE_SLASHES + 1) }), PLACES)).toBe(true);
    // Just under the bound, a value that names nothing rides and one that names the checkout is still caught.
    expect(isPlaceOnly(stdio('npx', ['pkg'], { K: 'a'.repeat(MAX_VALUE_LENGTH - 10) }), PLACES)).toBe(false);
    expect(isPlaceOnly(stdio('npx', ['pkg'], { K: `${'x'.repeat(MAX_VALUE_LENGTH - 20)} /ws/repo/x` }), PLACES)).toBe(
      true,
    );
    expect(isPlaceOnly(stdio('npx', ['pkg'], { K: 'a/'.repeat(MAX_VALUE_SLASHES) }), PLACES)).toBe(true);
  });
});

describe('the places a repository may be reached at', () => {
  test('every repository root, the real top, and the main checkout of a worktree, each cleaned', () => {
    expect(
      repoPlaces(['/ws/repo/', '/ws/other', 'relative', '/'], { top: '/data/ws/repo', common: '/ws/main/.git' }),
    ).toEqual(['/ws/repo', '/ws/other', '/data/ws/repo', '/ws/main']);
  });

  test('a common directory that is not a .git folder, or no identity, adds nothing', () => {
    expect(repoPlaces(['/ws/repo'], { common: '/ws/repo' })).toEqual(['/ws/repo']);
    expect(repoPlaces(['/ws/repo'], undefined)).toEqual(['/ws/repo']);
  });

  test('a path is in a place by its resolved spelling, never by a shared prefix', () => {
    expect(inPlaces('/ws/repo/x', ['/ws/repo'])).toBe(true);
    expect(inPlaces('/ws/repo', ['/ws/repo'])).toBe(true);
    expect(inPlaces('/ws/repository/x', ['/ws/repo'])).toBe(false);
    expect(inPlaces('/ws/other/../repo/x', ['/ws/repo'])).toBe(true);
  });
});
