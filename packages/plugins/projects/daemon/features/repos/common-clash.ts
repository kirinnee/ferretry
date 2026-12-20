import { basename } from 'node:path';
import {
  type ProjectId,
  type ProjectInfo,
  type ProjectRefusal,
  projectOwningCommon,
  REPO_CLASH_CODE,
} from '../../../contract/index.ts';
import type { ProjectFolders } from '../../lib/ports.ts';
import { isHomeOrAbove } from '../folders/fence.ts';

const plain = (path: string): string => path.replace(/\/+$/u, '') || '/';

/**
 * What a project owns for a clash: a project that is the home folder or above lists whatever repository its scan reaches, which
 * is no ownership, so only its own repository and the ones given to it count. The registry reads the same rule.
 */
const owning = (project: ProjectInfo, home: string): ProjectInfo => {
  if (!isHomeOrAbove(plain(project.path), home)) return project;
  const { repos: _scan, ...rest } = project;
  return rest;
};

/**
 * The project, other than `self`, that already owns a Git common directory: its own repository, a clone or work tree its scan
 * recorded (wherever the repository really lives), or a repository from elsewhere. A repository has ONE owner however many
 * checkouts it has, so a second project cannot take another checkout of it. Read from the shared resolver's facts, never
 * re-derived here: the owner is the one `projectOwningCommon` names (its own repository, else the deepest folder), and a project
 * that is the home folder or above (`home`) owns what its scan lists only as far as its own repository and the ones given to it.
 */
export const commonClash = (
  projects: readonly ProjectInfo[],
  self: ProjectId,
  commonDirectory: string,
  folder: string,
  home: string,
): ProjectRefusal | undefined => {
  const target = plain(commonDirectory);
  const owner = projectOwningCommon(
    projects.filter(other => other.id !== self).map(other => owning(other, home)),
    target,
  );
  return owner === undefined
    ? undefined
    : {
        code: REPO_CLASH_CODE,
        message: `${basename(folder) || folder} already belongs to the project ${owner.name}. Remove it there first.`,
        project: { id: owner.id, name: owner.name },
      };
};

/**
 * The same question for a folder somebody names: its Git common directory is read through the machine. A folder that cannot be
 * read here answers nothing (the registry gives that refusal in its own words).
 */
export const folderClash = async (
  projects: readonly ProjectInfo[],
  self: ProjectId,
  folders: Pick<ProjectFolders, 'canonical' | 'gitCommonDirectory' | 'home'>,
  named: string,
): Promise<ProjectRefusal | undefined> => {
  try {
    const root = await folders.canonical(named);
    const common = await folders.gitCommonDirectory(root);
    return common === undefined ? undefined : commonClash(projects, self, common, root, await folders.home());
  } catch {
    return undefined;
  }
};
