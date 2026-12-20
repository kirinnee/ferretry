import { basename } from 'node:path';
import {
  type ProjectId,
  type ProjectInfo,
  type ProjectRefusal,
  projectCommonDirectories,
  projectOwningCommon,
  REPO_CLASH_CODE,
} from '../../../contract/index.ts';
import type { ProjectFolders } from '../../lib/ports.ts';

const plain = (path: string): string => path.replace(/\/+$/u, '') || '/';

/** Whether the project's own folder is the folder or above it: its scan lists whatever Git repository sits there. */
const encloses = (project: ProjectInfo, folder: string): boolean => {
  const home = plain(project.path);
  const inside = plain(folder);
  return inside === home || inside.startsWith(home === '/' ? '/' : `${home}/`);
};

/** Whether the Git directory is the project's own repository (its folder is a checkout of it). */
const ownRepository = (project: ProjectInfo, target: string): boolean =>
  project.git !== undefined && plain(project.git.commonDirectory) === target;

/**
 * The project, other than `self`, that already owns a Git common directory: its own repository, a clone or work tree its scan
 * recorded (wherever the repository really lives), or a repository from elsewhere. A repository has ONE owner however many
 * checkouts it has, so a second project cannot take another checkout of it. Read from the shared resolver's facts, never
 * re-derived here: the owner is the one `projectOwningCommon` names (its own repository, else the deepest folder), and a project
 * whose own folder encloses `folder` (a home project: its scan lists whatever sits inside it) is no owner unless the repository
 * is its own. Moving or adding a folder inside a home project is not a clash with that project.
 */
export const commonClash = (
  projects: readonly ProjectInfo[],
  self: ProjectId,
  commonDirectory: string,
  folder: string,
): ProjectRefusal | undefined => {
  const target = plain(commonDirectory);
  const owners = projects.filter(
    other =>
      other.id !== self &&
      projectCommonDirectories(other).has(target) &&
      (ownRepository(other, target) || !encloses(other, folder)),
  );
  const owner = projectOwningCommon(owners, target);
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
  folders: Pick<ProjectFolders, 'canonical' | 'gitCommonDirectory'>,
  named: string,
): Promise<ProjectRefusal | undefined> => {
  try {
    const root = await folders.canonical(named);
    const common = await folders.gitCommonDirectory(root);
    return common === undefined ? undefined : commonClash(projects, self, common, root);
  } catch {
    return undefined;
  }
};
