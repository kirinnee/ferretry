import { basename } from 'node:path';
import {
  type ProjectId,
  type ProjectInfo,
  type ProjectRefusal,
  projectCommonDirectories,
  REPO_CLASH_CODE,
} from '../../../contract/index.ts';
import type { ProjectFolders } from '../../lib/ports.ts';

/**
 * The project, other than `self`, that already owns a Git common directory: its own repository, a clone or work tree its scan
 * recorded (wherever the repository really lives), or a repository from elsewhere. A repository has ONE owner however many
 * checkouts it has, so a second project cannot take another checkout of it. Read from the shared resolver's facts, never
 * re-derived here.
 */
export const commonClash = (
  projects: readonly ProjectInfo[],
  self: ProjectId,
  commonDirectory: string,
  folder: string,
): ProjectRefusal | undefined => {
  const target = commonDirectory.replace(/\/+$/u, '') || '/';
  const owner = projects.find(other => other.id !== self && projectCommonDirectories(other).has(target));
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
