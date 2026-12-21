import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';

/**
 * Yes only when an ACTIVE project that is on this machine owns the exact folder right now (its own folder, a repository it holds,
 * a managed checkout it lists, or a repository from elsewhere): compared literally, no ancestor and no rule of Warden's own. No
 * Projects, an archived or deleted project, or a folder no project names is no.
 */
export function trustedPromptFolder(
  ferrets: Pick<FerretsApi, 'workFolder'>,
  projects: () => Pick<ProjectsApi, 'list'> | undefined,
) {
  return async (id: string): Promise<string | undefined> => {
    const own = await ferrets.workFolder(id as FerretId);
    if (own === undefined) return undefined;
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
