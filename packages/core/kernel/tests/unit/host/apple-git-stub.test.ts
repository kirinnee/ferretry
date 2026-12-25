import { describe, expect, test } from 'bun:test';
import {
  APPLE_GIT_STUB,
  type AppleToolsFacts,
  DEVELOPER_TOOL_FILES,
  type PathKind,
  programNotFoundError,
  wouldRunAppleGitStub,
} from '../../../host/adapters/apple-git-stub.ts';
import { bunSpawn } from '../../../host/adapters/process.ts';

/** A machine written longhand: its platform and the paths that exist on it (files and folders). */
const machine = (
  platform: string,
  present: Readonly<Record<string, PathKind>>,
): AppleToolsFacts & { readonly looked: string[] } => {
  const looked: string[] = [];
  return {
    platform,
    looked,
    kind: path => {
      looked.push(path);
      return present[path];
    },
  };
};

const STOCK_MAC = { [APPLE_GIT_STUB]: 'file' } as const;
const PATH = '/usr/local/bin:/usr/bin:/bin';

describe('wouldRunAppleGitStub', () => {
  test('a Mac whose git is the stub and that has no developer tools: refused', () => {
    expect(wouldRunAppleGitStub('git', PATH, machine('darwin', STOCK_MAC))).toBe(true);
    expect(wouldRunAppleGitStub(APPLE_GIT_STUB, PATH, machine('darwin', STOCK_MAC))).toBe(true);
  });

  test('each of the three developer-tools files is enough to let git run', () => {
    expect([...DEVELOPER_TOOL_FILES]).toEqual([
      '/Library/Developer/CommandLineTools/usr/bin/git',
      '/var/db/xcode_select_link',
      '/Applications/Xcode.app',
    ]);
    for (const [file, kind] of [
      ['/Library/Developer/CommandLineTools/usr/bin/git', 'file'],
      ['/var/db/xcode_select_link', 'other'],
      ['/Applications/Xcode.app', 'directory'],
    ] as const) {
      expect(wouldRunAppleGitStub('git', PATH, machine('darwin', { ...STOCK_MAC, [file]: kind }))).toBe(false);
    }
  });

  test('a "no" is never remembered: the same call answers true, then false right after the tools arrive, then true again', () => {
    const present: Record<string, PathKind> = { ...STOCK_MAC };
    const facts = machine('darwin', present);
    expect(wouldRunAppleGitStub('git', PATH, facts)).toBe(true);
    present['/Library/Developer/CommandLineTools/usr/bin/git'] = 'file';
    expect(wouldRunAppleGitStub('git', PATH, facts)).toBe(false);
    delete present['/Library/Developer/CommandLineTools/usr/bin/git'];
    expect(wouldRunAppleGitStub('git', PATH, facts)).toBe(true);
  });

  test('a git of Homebrew or Nix that comes first on the path is a real git', () => {
    const facts = machine('darwin', { ...STOCK_MAC, '/opt/homebrew/bin/git': 'file' });
    expect(wouldRunAppleGitStub('git', `/opt/homebrew/bin:${PATH}`, facts)).toBe(false);
    expect(wouldRunAppleGitStub('git', `/opt/homebrew/bin:${PATH}`, facts)).toBe(false);
    // Only a git on a path that is not searched before /usr/bin is left behind it.
    expect(wouldRunAppleGitStub('git', `${PATH}:/opt/homebrew/bin`, facts)).toBe(true);
  });

  test('only macOS, and only git: Linux, other programs and other gits are never touched', () => {
    expect(wouldRunAppleGitStub('git', PATH, machine('linux', STOCK_MAC))).toBe(false);
    for (const program of ['gh', 'tmux', 'ssh', '/opt/homebrew/bin/git', '/usr/bin/gitk'])
      expect(wouldRunAppleGitStub(program, PATH, machine('darwin', STOCK_MAC))).toBe(false);
    // No git on the path at all: nothing here to refuse (the spawn itself says "not found").
    expect(wouldRunAppleGitStub('git', PATH, machine('darwin', {}))).toBe(false);
  });

  test('looks at paths only: the facts are asked about files and nothing else', () => {
    const facts = machine('darwin', STOCK_MAC);
    wouldRunAppleGitStub('git', PATH, facts);
    expect(facts.looked).toEqual(['/usr/local/bin/git', '/usr/bin/git', ...DEVELOPER_TOOL_FILES]);
  });
});

describe('programNotFoundError', () => {
  test('is the error Bun raises for a program that is not on the path', () => {
    const error = programNotFoundError('git') as Error & { code?: string; errno?: number };
    expect(error.message).toBe('Executable not found in $PATH: "git"');
    expect(error.code).toBe('ENOENT');
    expect(error.errno).toBe(-2);
  });
});

describe('bunSpawn on a Mac without developer tools', () => {
  const noTools = machine('darwin', STOCK_MAC);
  const spawn = bunSpawn({ PATH, HOME: '/Users/sam' }, undefined, undefined, {}, {}, undefined, undefined, noTools);

  test('run, runBytes and start of git are refused as "not found", and nothing is started', async () => {
    await expect(spawn.run('git', ['--version'])).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(spawn.runBytes('git', ['--version'])).rejects.toMatchObject({ code: 'ENOENT' });
    expect(() => spawn.start('git', ['clone', '--', 'https://example.test/x.git', '/tmp/x'])).toThrow(
      /Executable not found/u,
    );
    expect(() => spawn.start('git', ['--version'], { detached: true })).toThrow(/Executable not found/u);
  });

  test('another program is not looked at: it starts, or fails for its own reasons', async () => {
    const result = await spawn.run('/bin/echo', ['hello']).catch((error: unknown) => error);
    expect(result).toMatchObject({ exitCode: 0 });
  });

  test('a search path with no git in it is the plain "not found" of the spawn, and the guard only looks', async () => {
    const present: Record<string, PathKind> = { ...STOCK_MAC };
    const facts = machine('darwin', present);
    const live = bunSpawn(
      { PATH: '/nonexistent-v4g', HOME: '/Users/sam' },
      undefined,
      undefined,
      {},
      {},
      undefined,
      undefined,
      facts,
    );
    // PATH here holds no git, so nothing resolves to the stub: the real "not found" of Bun, not our guard, answers.
    await expect(live.run('git', ['--version'])).rejects.toMatchObject({ code: 'ENOENT' });
    expect(facts.looked).toEqual(['/nonexistent-v4g/git']);
  });
});
