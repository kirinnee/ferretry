import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';

/** Compare registered canonical names exactly; no ancestor grants and no filesystem rule of Warden's own. */
export function trustedPromptFolder(
  ferrets: Pick<FerretsApi, 'workFolder' | 'managedWorktrees'>,
  projects: () => Pick<ProjectsApi, 'list'> | undefined,
) {
  return async (id: string): Promise<string | undefined> => {
    const own = await ferrets.workFolder(id as FerretId);
    if (own === undefined) return undefined;
    const managed = await ferrets.managedWorktrees?.();
    if (
      managed?.some(
        row =>
          row.path === own.folder &&
          row.origin !== 'adopted' &&
          row.removedAt === undefined &&
          row.unresolved === undefined,
      )
    )
      return own.folder;
    const listed = await projects()?.list();
    if (
      listed?.some(
        project =>
          project.archivedAt === undefined &&
          ((project.git !== undefined && project.path === own.folder) ||
            project.repos?.some(repo =>
              [repo.path, ...(repo.checkoutPaths ?? [])].some(
                path => (path === '.' ? project.path : `${project.path}/${path}`) === own.folder,
              ),
            ) ||
            project.extraRepos?.some(repo => repo.path === own.folder)),
      )
    )
      return own.folder;
    return undefined;
  };
}
