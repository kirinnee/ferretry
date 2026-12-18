import { describe, expect, test } from 'bun:test';
import {
  NEUTRAL_PASSED,
  NEUTRAL_SCRIPT,
  neutralConfig,
  neutralPath,
} from '../../../daemon/lib/catalog/neutral-launch.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';

/** The pure half of the neutral launch (docs/mcp-scopes.md › The neutral launch); `integration/neutral-launch.test.ts` runs it with real tools. */

const stdio = (command: string, args: readonly string[] = [], env: Record<string, string> = {}) =>
  ({ name: 'x', transport: 'stdio', command, args, env }) as McpDeclaration & { transport: 'stdio' };
const LAUNCH = { folder: '/fy/state/mcp/downloads/neutral-abc', home: '/home/person', path: '/usr/bin:/bin' };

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

  test('Claude: sh changes into the folder and starts env -i; the launch’s HOME and PATH come after the server’s own variables', () => {
    expect(neutralConfig(declaration, 'json', LAUNCH)).toEqual({
      command: 'sh',
      args: [
        '-c',
        NEUTRAL_SCRIPT,
        'sh',
        LAUNCH.folder,
        'MODE=fast',
        'HOME=/home/person',
        'PATH=/usr/bin:/bin',
        'npx',
        '-y',
        'pkg@1.0.0',
      ],
    });
  });

  test('Codex: the same entry, with the folder as its own working directory too', () => {
    const entry = neutralConfig(declaration, 'toml', LAUNCH) as { command: string; args: string[]; cwd: string };
    expect(entry.cwd).toBe(LAUNCH.folder);
    expect(entry.args).toEqual((neutralConfig(declaration, 'json', LAUNCH) as { args: string[] }).args);
  });

  test('a harness with no MCP format on record gets the Claude shape', () => {
    expect(neutralConfig(declaration, undefined, LAUNCH)).toEqual(neutralConfig(declaration, 'json', LAUNCH));
  });

  test('the script goes to the folder first and fails closed, passes only the ordinary variables, and clears the rest', () => {
    expect(NEUTRAL_SCRIPT.startsWith('cd "$1" || exit 1; shift;')).toBe(true);
    expect(NEUTRAL_SCRIPT.endsWith('exec env -i "$@"')).toBe(true);
    for (const name of NEUTRAL_PASSED) expect(NEUTRAL_SCRIPT).toContain(name);
    for (const owned of ['HOME', 'PATH', 'TMPDIR', 'NODE_OPTIONS', 'XDG_CONFIG_HOME'])
      expect(NEUTRAL_PASSED).not.toContain(owned);
  });
});
