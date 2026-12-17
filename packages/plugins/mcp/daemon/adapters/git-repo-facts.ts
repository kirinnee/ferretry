import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { RepoFacts } from '../lib/catalog/repo-identity.ts';

/**
 * What git says about a folder, through the kernel's spawn port with the hardened arguments and scrubbed environment every
 * git child of the product gets (the folder is somebody else's: its own configuration must run nothing). The reads: the common
 * directory (shared by every worktree of a clone), the work tree's top, the `origin` address and the branch.
 *
 * `origin` is read from the repository's own configuration with `--local --no-includes`: an `include.path` in it names a file the
 * repository does not hold, and that file is no part of what the repository says about itself.
 *
 * A folder only counts as a worktree of that common directory when git LISTS it there (`git worktree list`, both sides real
 * paths): a folder whose `.git` file merely says `gitdir: <another clone>/.git` is not one, and is taken for what it is, a
 * folder git does not know. Without that, such a file would report the other clone's common directory, origin and branch.
 *
 * A folder git does not know is its own common directory, with no origin and no branch.
 *
 * `realpath` is how a path's real spelling is found (a port: this adapter touches no file itself); a path it cannot resolve
 * is no worktree.
 */
export function gitRepoFacts(
  spawn: Pick<KernelPorts['spawn'], 'run'>,
  realpath: (path: string) => Promise<string>,
): (root: string) => Promise<RepoFacts> {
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
  const real = async (path: string): Promise<string | undefined> => await realpath(path).catch(() => undefined);
  return async root => {
    const [common, top, listed, origin, branch] = await Promise.all([
      git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
      git(root, ['rev-parse', '--show-toplevel']),
      git(root, ['worktree', 'list', '--porcelain', '-z']),
      git(root, ['config', '--local', '--no-includes', '--get', 'remote.origin.url']),
      git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    ]);
    const here = top === undefined ? undefined : await real(top);
    // `-z`: a path may hold a newline, never a NUL, so a folder's name cannot write a line of its own into the list.
    const worktrees = await Promise.all(
      (listed?.split('\0') ?? []).filter(line => line.startsWith('worktree ')).map(line => real(line.slice(9))),
    );
    return common === undefined || here === undefined || !worktrees.includes(here)
      ? { common: root }
      : { common, top: here, origin, branch };
  };
}
