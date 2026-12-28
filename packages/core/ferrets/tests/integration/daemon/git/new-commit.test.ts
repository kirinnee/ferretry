import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { isNewCommit } from '../../../../daemon/adapters/git/new-commit.ts';

/** The real Git: which commit is new work, and which only ends a merge, a cherry-pick or a revert that waits for it. */
let home = '';
const git = async (...args: string[]): Promise<number> =>
  await Bun.spawn(['git', '-c', 'user.name=a', '-c', 'user.email=a@example.com', '-C', join(home, 'repo'), ...args], {
    stdout: 'ignore',
    stderr: 'ignore',
  }).exited;
const real: Pick<SpawnPort, 'run'> = {
  run: async (program, args) => {
    const child = Bun.spawn([program, ...args], { stdout: 'pipe', stderr: 'ignore' });
    return { exitCode: await child.exited, signal: null, stdout: await new Response(child.stdout).text(), stderr: '' };
  },
};
const line = async (text: string, branch: string): Promise<void> => {
  await git('checkout', '-q', '-B', branch, 'root');
  await writeFile(join(home, 'repo/a.txt'), text);
  await git('commit', '-qam', branch);
};

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'new-commit-'));
  await mkdir(join(home, 'repo'));
  await mkdir(join(home, 'plain'));
  await git('init', '-q');
  await writeFile(join(home, 'repo/a.txt'), 'one\n');
  await git('add', 'a.txt');
  await git('commit', '-qm', 'root');
  await git('branch', 'root');
  await line('two\n', 'left');
  await line('three\n', 'right');
});
afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('is a commit here new work', () => {
  test('in a repository where nothing stands open it is; outside of one, or where Git does not answer, nobody is held', async () => {
    expect(await isNewCommit(real, join(home, 'repo'))).toBe(true);
    expect(await isNewCommit(real, join(home, 'plain'))).toBe(false);
    expect(await isNewCommit(real, join(home, 'nowhere'))).toBe(false);
    const silent = { run: async () => ({ exitCode: null, signal: 'SIGTERM', stdout: '', stderr: '' }) };
    expect(await isNewCommit(silent, join(home, 'repo'))).toBe(false);
    const missing = { run: async () => await Promise.reject(new Error('no git')) };
    expect(await isNewCommit(missing, join(home, 'repo'))).toBe(false);
  });

  test.each([['merge'], ['rebase'], ['cherry-pick'], ['revert']])(
    'a %s that waits for its commit is no new work',
    async what => {
      await git('checkout', '-q', 'right');
      expect(await git(what, what === 'revert' ? 'left' : 'left')).not.toBe(0);
      expect(await isNewCommit(real, join(home, 'repo'))).toBe(false);
      await git(what, '--abort');
      expect(await isNewCommit(real, join(home, 'repo'))).toBe(true);
    },
  );
});
