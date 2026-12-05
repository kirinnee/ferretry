import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The script resolves its repository from its own location, so each test runs a COPY inside a throwaway tree. */
const root = join(import.meta.dir, '../..');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

const run = (cwd: string, args: readonly string[], env: Record<string, string>) => {
  const result = Bun.spawnSync([join(cwd, 'scripts/ci/build-time.sh'), ...args], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: cwd,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      ...env,
    },
  });
  return { code: result.exitCode, out: result.stdout.toString().trim(), err: result.stderr.toString() };
};

/** A copy of the script in a tree with no git (`withGit` false) or one commit made at a fixed committer time. */
function tree(withGit: boolean): string {
  const directory = mkdtempSync(join(tmpdir(), 'build-time-'));
  scratch.push(directory);
  mkdirSync(join(directory, 'scripts/ci'), { recursive: true });
  copyFileSync(join(root, 'scripts/ci/build-time.sh'), join(directory, 'scripts/ci/build-time.sh'));
  chmodSync(join(directory, 'scripts/ci/build-time.sh'), 0o755);
  if (withGit) {
    const date = '1796446496 +0000';
    const env = { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date, GIT_CONFIG_GLOBAL: '/dev/null' };
    for (const argv of [
      ['init', '-q'],
      ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'],
    ])
      Bun.spawnSync(['git', '-C', directory, ...argv], { env });
  }
  return directory;
}

describe('scripts/ci/build-time.sh: the one owner of a build’s stamp', () => {
  test('FY_BUILD_TIME wins, with or without git (a nix sandbox has none)', () => {
    expect(run(tree(false), [], { FY_BUILD_TIME: '1796446496' })).toMatchObject({ code: 0, out: '1796446496' });
    expect(run(tree(true), [], { FY_BUILD_TIME: '42' })).toMatchObject({ code: 0, out: '42' });
  });

  test('without the variable it is the checkout’s commit (committer) time', () => {
    expect(run(tree(true), [], {})).toMatchObject({ code: 0, out: '1796446496' });
    expect(run(tree(true), ['--defines'], {})).toMatchObject({ code: 0, out: '__FY_BUILD_TIME__=1796446496' });
  });

  test('with neither the variable nor git it FAILS, never a silent 0', () => {
    const result = run(tree(false), [], {});
    expect(result.code).toBe(1);
    expect(result.out).toBe('');
    expect(result.err).toContain('FY_BUILD_TIME is not set');
  });

  test('a stamp that is not a positive whole number, and an unknown argument, are refused', () => {
    for (const bad of ['0', '-5', '1.5', 'soon']) expect(run(tree(false), [], { FY_BUILD_TIME: bad }).code).toBe(1);
    expect(run(tree(false), ['--nope'], { FY_BUILD_TIME: '1' }).code).toBe(1);
  });
});
