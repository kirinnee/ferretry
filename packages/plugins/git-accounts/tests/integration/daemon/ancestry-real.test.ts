/**
 * Whether a push overwrites a branch, over a REAL repository, real git and the kernel's real spawn: a branch that only grew, one
 * that was rewritten, a commit the folder does not know, and every way the question can not be asked.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn } from '@ferretry/kernel/host';
import { pushOverwrites } from '../../../daemon/adapters/ancestry.ts';

const PATH = process.env.PATH ?? '/usr/bin:/bin';
const gitProgram = Bun.which('git') as string;
const spawn = bunSpawn({ PATH }, () => undefined, {}, { PATH });
const trusted = async () => ({ program: gitProgram, path: PATH });

let folder = '';
let first = '';
let second = '';
let rewritten = '';

const git = (...args: string[]): string => {
  const answer = Bun.spawnSync([gitProgram, '-C', folder, ...args], {
    env: { PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (answer.exitCode !== 0) throw new Error(answer.stderr.toString());
  return answer.stdout.toString().trim();
};
const commit = (message: string): string => {
  const who = ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false'];
  git(...who, 'commit', '--allow-empty', '-qm', message);
  return git('rev-parse', 'HEAD');
};

beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'ga-ancestry-')));
  git('init', '-q');
  first = commit('first');
  second = commit('second');
  git('checkout', '-q', '--detach', first);
  rewritten = commit('written anew');
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const overwrites = pushOverwrites(spawn, trusted, async ferret => (ferret === 'no-folder' ? undefined : folder));

describe('whether a push overwrites what the branch holds, asked of real git', () => {
  test('a branch that only grew is not overwritten, and a new branch overwrites nothing', async () => {
    expect(await overwrites({ ferret: 'f', oldSha: first, newSha: second })).toBe(false);
    expect(await overwrites({ ferret: 'f', oldSha: '0'.repeat(40), newSha: second })).toBe(false);
  });

  test('a branch whose last commit is not in the new one is overwritten', async () => {
    expect(await overwrites({ ferret: 'f', oldSha: second, newSha: rewritten })).toBe(true);
    expect(await overwrites({ ferret: 'f', oldSha: second, newSha: first })).toBe(true);
  });

  test('what can not be told counts as overwriting: an unknown commit, no commit at all, no folder, no git', async () => {
    expect(await overwrites({ ferret: 'f', oldSha: 'a'.repeat(40), newSha: second })).toBe(true);
    expect(await overwrites({ ferret: 'f', oldSha: '--help', newSha: second })).toBe(true);
    expect(await overwrites({ ferret: 'no-folder', oldSha: first, newSha: second })).toBe(true);
    const noGit = pushOverwrites(
      spawn,
      async () => {
        throw new Error('no git here');
      },
      async () => folder,
    );
    expect(await noGit({ ferret: 'f', oldSha: first, newSha: second })).toBe(true);
  });
});
