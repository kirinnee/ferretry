import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * WHEN THE CHECK BUILDS AGAIN (tinyasr-again.sh): never where the files are the base's, always where they are not or it cannot tell. The
 * build itself needs compilers and the network and runs at GitHub; here `rustup`, its first step, is a stand-in that says it was reached.
 */
const root = mkdtempSync(join(tmpdir(), 'fy-tinyasr-again-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const FILES = 'packages/plugins/voice/native/tinyasr';
const origin = join(root, 'origin');
const run = (cwd: string, command: readonly string[], env: Record<string, string> = {}) => {
  const done = Bun.spawnSync([...command], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env },
  });
  return { code: done.exitCode, out: `${done.stdout.toString()}${done.stderr.toString()}` };
};
const git = (cwd: string, ...args: readonly string[]): string => {
  const done = run(cwd, ['git', '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
  if (done.code !== 0) throw new Error(done.out);
  return done.out.trim();
};
mkdirSync(join(origin, FILES), { recursive: true });
mkdirSync(join(origin, 'scripts/ci'), { recursive: true });
mkdirSync(join(origin, '.github/workflows'), { recursive: true });
cpSync(join(import.meta.dir, 'tinyasr-again.sh'), join(origin, 'scripts/ci/tinyasr-again.sh'));
writeFileSync(join(origin, '.github/workflows/ci.yaml'), 'name: CI\n');
writeFileSync(join(origin, FILES, 'lib.so'), 'as built');
writeFileSync(join(origin, 'other.txt'), 'one');
git(origin, 'init', '-q', '-b', 'main');
git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
git(origin, 'add', '-A');
git(origin, 'commit', '-q', '-m', 'base');
const base = git(origin, 'rev-parse', 'HEAD');
const bin = join(root, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'rustup'), '#!/bin/sh\necho IT BUILDS\nexit 9\n');
chmodSync(join(bin, 'rustup'), 0o755);

/** A one-commit checkout of a head that changes one file, as GitHub makes it. */
const check = (changed: string, baseSha: string, ...args: readonly string[]) => {
  const head = mkdtempSync(join(root, 'head-'));
  git(head, 'clone', '-q', '--depth', '1', `file://${origin}`, '.');
  writeFileSync(join(head, changed), 'two');
  git(head, 'add', '-A');
  git(head, 'commit', '-q', '-m', 'head');
  return run(head, ['bash', 'scripts/ci/tinyasr-again.sh', ...args], {
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    TINYASR_BASE_SHA: baseSha,
  });
};

describe('the check that builds TinyASR again', () => {
  test('a change of anything else does not build, and is green', () => {
    const { code, out } = check('other.txt', base);
    expect([code, out]).toEqual([0, expect.stringContaining('not built again') as unknown as string]);
  });

  test.each([
    ['a built file', `${FILES}/lib.so`],
    ['a new file beside them', `${FILES}/more.so`],
    ['its caller', '.github/workflows/ci.yaml'],
  ])('a change of %s builds, and is red unless the build gives the same', (_what, file) => {
    const { code, out } = check(file, base);
    expect([code, out]).toEqual([9, expect.stringContaining('IT BUILDS') as unknown as string]);
  });

  test.each([
    ['no base is named', ''],
    ['the base cannot be read', '0'.repeat(40)],
    ['the base is no commit', '--upload-pack=x'],
  ])('it builds when %s', (_what, sha) => {
    expect(check('other.txt', sha).out).toContain('IT BUILDS');
  });

  test('--always builds whatever the base says', () => {
    expect(check('other.txt', base, '--always').out).toContain('IT BUILDS');
  });
});
