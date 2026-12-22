import { basename } from 'node:path';
import {
  decideFolder,
  type ProjectId,
  type ProjectInfo,
  type ProjectRefusal,
  REPO_CLASH_CODE,
} from '../../../contract/index.ts';
import type { ProjectFolders } from '../../lib/ports.ts';

/** The table lines on which a project OWNS a repository for a clash: a home project's scan only lists what it reaches (lines 5-6). */
const OWNING = new Set(['attached', 'root', 'main-checkout', 'listed']);

/**
 * The project, other than `self`, that already owns a Git common directory: the one rule (`decideFolder`) asked about the folder
 * among the other projects, never re-derived here. Its own repository, a repository attached from elsewhere, or a clone or work tree
 * a scan recorded (wherever the repository really lives) is owned; a project that is the home folder or above (`home`) lists what
 * its scan reaches, which owns nothing. A repository has ONE owner however many checkouts it has, so a second project cannot take
 * another checkout of it. Two projects tied for it both own it: the first of them is named.
 */
export const commonClash = (
  projects: readonly ProjectInfo[],
  self: ProjectId,
  commonDirectory: string,
  folder: string,
  home: string,
): ProjectRefusal | undefined => {
  const decided = decideFolder({
    projects: projects.filter(other => other.id !== self),
    folder,
    commonDirectory,
    home,
  });
  const owner = OWNING.has(decided.via) ? decided.claimants[0] : undefined;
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
