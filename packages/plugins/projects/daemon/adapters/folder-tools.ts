import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';

/** Whether the folder is a linked worktree: Git's own directory for it is not the repository's common one. A host without Git, or a folder that is none, answers no. */
export const kernelLinkedWorktree =
  (kernel: Pick<KernelPorts, 'spawn'>) =>
  async (folder: string): Promise<boolean> => {
    try {
      const done = await kernel.spawn.run(
        'git',
        [
          ...HARDENED_GIT_ARGUMENTS,
          '-C',
          folder,
          'rev-parse',
          '--path-format=absolute',
          '--git-dir',
          '--git-common-dir',
        ],
        { env: gitEnvironment({}, false) },
      );
      if (done.exitCode !== 0) return false;
      const [own, common] = done.stdout.trim().split('\n');
      return own !== undefined && common !== undefined && own.startsWith('/') && own !== common;
    } catch {
      return false;
    }
  };

/** Whether `direnv` is on the search path the daemon gives its ferrets; asked every time, never remembered. */
export const kernelDirenvPresent = (kernel: Pick<KernelPorts, 'paths'>) => async (): Promise<boolean> => {
  try {
    return (await kernel.paths.which('direnv')) !== undefined;
  } catch {
    return false;
  }
};
