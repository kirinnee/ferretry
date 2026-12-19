import { projectGroup } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from './wire.ts';

const normalized = (folder: string): string => folder.replace(/\/+$/, '') || '/';

/** The project holding an absolute folder: its named worktrees first, then the deepest home or attached repository. */
export const projectHoldingFolder = (projects: readonly ProjectInfo[], folder: string): ProjectInfo | undefined => {
  const target = normalized(folder);
  const segments = target.split('/');
  const filed = projects.find(project =>
    segments.some((segment, index) => segment === projectGroup(project) && segments[index - 1]?.endsWith('-worktrees')),
  );
  if (filed !== undefined) return filed;
  let holder: ProjectInfo | undefined;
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
