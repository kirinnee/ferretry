import { projectGroup } from '@ferretry/core-ferrets/contract';
const normalized = (folder: string): string => folder.replace(/\/+$/, '') || '/';

/** What holding a folder needs of a project: its id, its folder and the repositories it holds from elsewhere. A `ProjectInfo` is one. */
export interface HoldingProject {
  readonly id: string;
  readonly path: string;
  readonly extraRepos?: readonly { readonly path: string }[] | undefined;
}

/** The project holding an absolute folder: its named worktrees first, then the deepest home or attached repository. */
export const projectHoldingFolder = <T extends HoldingProject>(
  projects: readonly T[],
  folder: string,
): T | undefined => {
  const target = normalized(folder);
  const segments = target.split('/');
  const filed = projects.find(project =>
    segments.some((segment, index) => segment === projectGroup(project) && segments[index - 1]?.endsWith('-worktrees')),
  );
  if (filed !== undefined) return filed;
  let holder: T | undefined;
  let depth = -1;
  for (const project of projects) {
    for (const root of [project.path, ...(project.extraRepos ?? []).map(repo => repo.path)]) {
      const path = normalized(root);
      if ((target === path || target.startsWith(path === '/' ? '/' : `${path}/`)) && path.length > depth) {
        holder = project;
        depth = path.length;
      }
    }
  }
  return holder;
};
