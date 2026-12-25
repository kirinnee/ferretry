import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AppleToolsFacts,
  APPLE_GIT_STUB,
  DEVELOPER_TOOL_FILES,
  type PathKind,
  programNotFoundError,
  realAppleToolsFacts,
  wouldRunAppleGitStub,
} from '../../../host/adapters/apple-git-stub.ts';
import { bunSpawn } from '../../../host/adapters/process.ts';

/** A Mac written longhand: the paths that exist on it, and every path the guard asked about. */
const machine = (present: Readonly<Record<string, PathKind>>): AppleToolsFacts & { readonly looked: string[] } => {
  const looked: string[] = [];
  return {
    platform: 'darwin',
    looked,
    kind: path => {
      looked.push(path);
      return present[path];
    },
  };
};

/** Real children (the integration tier): the guard answers before a child exists, and leaves every other start alone. */
describe('bunSpawn on a Mac without developer tools, over real children', () => {
  const noTools = machine({ [APPLE_GIT_STUB]: 'file' });
  const spawn = bunSpawn(
    { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/Users/sam' },
    undefined,
    undefined,
    {},
    {},
    undefined,
    undefined,
    noTools,
  );

  test('another program is not looked at: it starts, or fails for its own reasons', async () => {
    const result = await spawn.run('/bin/echo', ['hello']).catch((error: unknown) => error);
    expect(result).toMatchObject({ exitCode: 0 });
  });

  test('a search path with no git in it is the plain "not found" of the spawn, and the guard only looks', async () => {
    const present: Record<string, PathKind> = { [APPLE_GIT_STUB]: 'file' };
    const facts = machine(present);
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

/** The real look at paths, and every way the guard answers: the integration tier's one proof that the whole file runs. */
describe('the Apple git stub guard over the real look', () => {
  test('a path is a file, a folder, something else, or nothing', () => {
    const folder = mkdtempSync(join(tmpdir(), 'apple-git-stub-'));
    try {
      writeFileSync(join(folder, 'a-file'), '');
      expect(realAppleToolsFacts.kind(join(folder, 'a-file'))).toBe('file');
      expect(realAppleToolsFacts.kind(folder)).toBe('directory');
      expect(realAppleToolsFacts.kind('/dev/null')).toBe('other');
      expect(realAppleToolsFacts.kind(join(folder, 'nothing-here'))).toBeUndefined();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('the guard answers for each kind of start, on this machine and on a Mac written longhand', () => {
    expect(wouldRunAppleGitStub('git', '/usr/bin', realAppleToolsFacts)).toBe(
      realAppleToolsFacts.platform === 'darwin' &&
        DEVELOPER_TOOL_FILES.every(file => realAppleToolsFacts.kind(file) === undefined)
        ? realAppleToolsFacts.kind(APPLE_GIT_STUB) === 'file'
        : false,
    );
    const mac = machine({ [APPLE_GIT_STUB]: 'file' });
    expect(wouldRunAppleGitStub('git', '/usr/bin:/bin', mac)).toBe(true);
    expect(wouldRunAppleGitStub(APPLE_GIT_STUB, undefined, mac)).toBe(true);
    expect(wouldRunAppleGitStub('git', undefined, mac)).toBe(false);
    expect(wouldRunAppleGitStub('git', 'relative/bin:', mac)).toBe(false);
    expect(wouldRunAppleGitStub('gh', '/usr/bin', mac)).toBe(false);
    expect(
      wouldRunAppleGitStub(
        'git',
        '/usr/bin/',
        machine({ [APPLE_GIT_STUB]: 'file', '/Applications/Xcode.app': 'directory' }),
      ),
    ).toBe(false);
    expect(wouldRunAppleGitStub('git', '/usr/bin', { platform: 'linux', kind: () => 'file' })).toBe(false);
    expect(programNotFoundError('git')).toMatchObject({ code: 'ENOENT', errno: -2, path: 'git' });
  });
});
