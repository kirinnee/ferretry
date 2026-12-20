import { dirname, join } from 'node:path';
import { projectGroup } from '@ferretry/core-ferrets/contract';
import { type ProjectInfo, repoCommonDirectories } from '../../../contract/index.ts';

/** What the `repository` launch hook answers: the checkout managed work trees are made from, and the folder they are filed under. */
export interface LaunchRepository {
  readonly folder: string;
  readonly commonDirectory: string;
  readonly worktreeGroup: string;
}

const plain = (folder: string): string => folder.replace(/\/+$/u, '') || '/';

/**
 * The repository of a project that a Git common directory names, for the launch roots' `repository` hook: the project's own
 * repository (no common directory asked for), one from elsewhere (matched on the common directory it was added with), or one
 * found inside the folder (matched on EVERY checkout the row holds, not only its first clone, so a second clone of a grouped
 * repository gets a managed work tree too). `undefined` when the project holds no repository with that common directory.
 */
export const launchRepository = (
  found: ProjectInfo,
  commonDirectory: string | undefined,
): LaunchRepository | undefined => {
  const worktreeGroup = projectGroup(found);
  const own = found.git;
  if (commonDirectory !== undefined && commonDirectory !== own?.commonDirectory) {
    const extra = found.extraRepos?.find(each => each.commonDirectory === commonDirectory);
    if (extra !== undefined) return { folder: extra.path, commonDirectory, worktreeGroup };
    const wanted = plain(commonDirectory);
    const repo = found.repos?.find(each => repoCommonDirectories(found.path, each).includes(wanted));
    if (repo === undefined) return undefined;
    // A clone's own \`.git\` names its folder; a common directory a work tree points at elsewhere falls back to the row's first checkout.
    const folder = wanted.endsWith('/.git') ? dirname(wanted) : join(found.path, repo.path);
    return { folder, commonDirectory, worktreeGroup };
  }
  return own === undefined ? undefined : { folder: found.path, commonDirectory: own.commonDirectory, worktreeGroup };
};
