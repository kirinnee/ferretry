import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { RepoFacts } from '../lib/catalog/repo-identity.ts';

/**
 * What git says about a folder, through the kernel's spawn port with the hardened arguments and scrubbed environment every
 * git child of the product gets (the folder is somebody else's: its own configuration must run nothing). Three reads, each
 * its own answer: the common directory (shared by every worktree of a clone), the `origin` address and the branch.
 *
 * A folder git does not know is its own common directory, with no origin and no branch.
 */
export function gitRepoFacts(spawn: Pick<KernelPorts['spawn'], 'run'>): (root: string) => Promise<RepoFacts> {
  const git = async (root: string, args: readonly string[]): Promise<string | undefined> => {
    try {
      const done = await spawn.run('git', [...HARDENED_GIT_ARGUMENTS, '-C', root, ...args], {
        env: gitEnvironment({}, false),
      });
      const out = done.stdout.trim();
      return done.exitCode === 0 && out !== '' ? out : undefined;
    } catch {
      // A host without git makes the spawn itself fail: the same as a folder git does not know.
      return undefined;
    }
  };
  return async root => {
    const [common, origin, branch] = await Promise.all([
      git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
      git(root, ['config', '--get', 'remote.origin.url']),
      git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    ]);
    return common === undefined ? { common: root } : { common, origin, branch };
  };
}
