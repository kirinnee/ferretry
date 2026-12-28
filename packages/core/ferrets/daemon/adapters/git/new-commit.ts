import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '../../lib/worktrees/git-invocation.ts';

/** How long Git gets to say what stands open: under the time a rule is waited for, so a slow disk holds nobody. */
const GIT_WAIT = milliseconds(1_000);
/** What Git keeps while a merge, a rebase, a cherry-pick or a revert waits for its commit. */
const STANDS_OPEN = ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'] as const;

/**
 * Whether a commit in `folder` would be new work: a repository stands there, and Git waits for no commit of its own. FAIL OPEN: no
 * repository, no Git, or no answer in time is "no new commit", so nobody is held by what could not be read.
 */
export async function isNewCommit(spawn: Pick<SpawnPort, 'run'>, folder: string): Promise<boolean> {
  const says = async (args: readonly string[]): Promise<number | null> =>
    (
      await spawn.run('git', [...HARDENED_GIT_ARGUMENTS, '-C', folder, 'rev-parse', '--quiet', ...args], {
        env: gitEnvironment({}, true),
        timeout: GIT_WAIT,
      })
    ).exitCode;
  try {
    const [repository, ...open] = await Promise.all([
      says(['--git-dir']),
      ...STANDS_OPEN.map(async name => await says(['--verify', name])),
    ]);
    return repository === 0 && open.every(code => code === 1);
  } catch {
    return false;
  }
}
