import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { BoardProjectId } from '../../contract/index.ts';
import { GitSpawnCopies } from './github.ts';

/**
 * The GitHub repository a task's project names: its registered folder's `origin`, read the way the watcher reads it. `null` when the task
 * has no registered project (Unfiled), the folder names no GitHub repository, or it could not be read: a plan whose CI checks need a
 * repository is then refused at the write instead of at `fy round start`.
 */
export const projectRepository = (
  projects: () => ProjectsApi | undefined,
  kernel: Pick<KernelPorts, 'spawn' | 'clock'>,
) => {
  const copies = new GitSpawnCopies(kernel.spawn, kernel.clock);
  return async (project: BoardProjectId | undefined): Promise<string | null> => {
    if (project === undefined) return null;
    const folder = (await projects()?.list())?.find(info => String(info.id) === project)?.path;
    return folder === undefined ? null : await copies.repositoryOf(folder);
  };
};
