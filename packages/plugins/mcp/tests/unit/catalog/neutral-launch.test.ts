import { describe, expect, test } from 'bun:test';
import {
  NEUTRAL_SCRIPT,
  NEUTRAL_SHELL,
  neutralConfig,
  neutralLoaderEnvironment,
  neutralPath,
} from '../../../daemon/lib/catalog/neutral-launch.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';

/** The pure half of the neutral launch (docs/mcp-scopes.md › The neutral launch); `integration/neutral-launch.test.ts` runs it with real tools. */

const stdio = (command: string, args: readonly string[] = [], env: Record<string, string> = {}) =>
  ({ name: 'x', transport: 'stdio', command, args, env }) as McpDeclaration & { transport: 'stdio' };
const LAUNCH = {
  folder: '/fy/state/mcp/downloads/neutral-abc',
  env: '/usr/bin/env',
  home: '/home/person',
  path: '/usr/bin:/bin',
  passed: { LANG: 'C.UTF-8', USER: 'someone' },
  platform: 'linux',
};

describe('the PATH a riding server is given', () => {
  test('the daemon’s own, without an entry that is relative, empty, odd, or inside the repository', () => {
    const path = neutralPath(
      [
        '/usr/bin',
        '',
        'bin',
        './bin',
        '../bin',
        '/ws/repo/node_modules/.bin',
        '/ws/repo',
        '/usr/../ws/repo/x',
        '/a/../b',
        '/opt/tool//bin',
        '/usr/local/bin/',
        '/ws/repository/bin',
      ].join(':'),
      ['/ws/repo'],
    );
    expect(path).toBe('/usr/bin:/usr/local/bin:/ws/repository/bin');
  });

  test('a PATH that leaves nothing, or none at all, is the plain system one', () => {
    expect(neutralPath('bin:/ws/repo/bin', ['/ws/repo'])).toBe('/usr/local/bin:/usr/bin:/bin');
    expect(neutralPath(undefined, [])).toBe('/usr/local/bin:/usr/bin:/bin');
  });
});

describe('the entry both harnesses are given', () => {
  const declaration = stdio('npx', ['-y', 'pkg@1.0.0'], { MODE: 'fast' });
  const LOADER = { LD_PRELOAD: '', LD_AUDIT: '', LD_LIBRARY_PATH: '' };

  test.each(['json', 'toml'] as const)('%s never serializes ambient proxy values into config or argv', format => {
    // Arrange: a synthetic authenticated proxy, assembled at run time.
    const proxy = `http://${['fake-user', 'fake-password'].join(':')}@proxy.invalid:8080`;
    const passed = { ...LAUNCH.passed, HTTP_PROXY: proxy, https_proxy: proxy, ALL_PROXY: proxy, no_proxy: proxy };
    // Act.
    const actual = neutralConfig(declaration, format, { ...LAUNCH, passed });
    // Assert: keep credentials out of assertion output too.
    expect(JSON.stringify(actual).includes(proxy)).toBe(false);
    expect(actual).toEqual(neutralConfig(declaration, format, LAUNCH));
  });

  test('Claude: the absolute env starts /bin/sh; passed variables, then the server’s own, then the launch’s HOME and PATH', () => {
    expect(neutralConfig(declaration, 'json', LAUNCH)).toEqual({
      command: '/usr/bin/env',
      args: [
        '-i',
        'LANG=C.UTF-8',
        'USER=someone',
        'MODE=fast',
        'HOME=/home/person',
        'PATH=/usr/bin:/bin',
        '/bin/sh',
        '-c',
        NEUTRAL_SCRIPT,
        'sh',
        LAUNCH.folder,
        'npx',
        '-y',
        'pkg@1.0.0',
      ],
      env: LOADER,
    });
  });

  test('Codex: the same entry, with the folder as its own working directory too', () => {
    const entry = neutralConfig(declaration, 'toml', LAUNCH) as Record<string, unknown>;
    expect(entry.cwd).toBe(LAUNCH.folder);
    expect(entry).toEqual({
      ...(neutralConfig(declaration, 'json', LAUNCH) as Record<string, unknown>),
      cwd: LAUNCH.folder,
    });
  });

  test('a harness with no MCP format on record gets the Claude shape', () => {
    expect(neutralConfig(declaration, undefined, LAUNCH)).toEqual(neutralConfig(declaration, 'json', LAUNCH));
  });

  test('on macOS the entry also clears the DYLD loader variables', () => {
    const entry = neutralConfig(declaration, 'json', { ...LAUNCH, platform: 'darwin' }) as { env: object };
    expect(entry.env).toEqual({ ...LOADER, DYLD_INSERT_LIBRARIES: '', DYLD_LIBRARY_PATH: '' });
    expect(neutralLoaderEnvironment('linux')).toEqual(LOADER);
  });

  test('nothing is looked up when it runs: no program by name, no printenv, no variable asked of the harness', () => {
    const entry = neutralConfig(declaration, 'json', LAUNCH) as { command: string; args: string[] };
    expect(entry.command.startsWith('/')).toBe(true);
    expect(entry.args[entry.args.indexOf('-c') - 1]).toBe(NEUTRAL_SHELL);
    expect(NEUTRAL_SHELL).toBe('/bin/sh');
    expect(NEUTRAL_SCRIPT).toBe('cd "$1" || exit 1; unset OLDPWD; shift; exec "$@"');
    for (const word of ['printenv', 'env ', '$(', '`']) expect(NEUTRAL_SCRIPT).not.toContain(word);
  });
});
