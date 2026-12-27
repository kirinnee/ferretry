/**
 * Explicit Git identities for in-memory project fixtures; worktrees require an explicit mapping. A project's own folder is a checkout only
 * when the project says so (its `git`, a `.` row, or no rows at all): the folder ABOVE its repositories is in no repository, as on a disk.
 */
import { resolve } from 'node:path';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { CommonDirectory } from '../../daemon/lib/account-for-folder.ts';

const isCheckout = (project: Pick<ProjectInfo, 'git' | 'repos'>): boolean =>
  project.git !== undefined ||
  (project.repos ?? []).length === 0 ||
  (project.repos ?? []).some(repo => repo.path === '.');

export function fakeCheckouts(
  projects: readonly Pick<ProjectInfo, 'path' | 'git' | 'repos' | 'extraRepos'>[],
  trees: Record<string, string> = {},
): CommonDirectory {
  const roots = projects.flatMap(project => [
    ...(isCheckout(project) ? [project.path] : []),
    ...(project.repos ?? []).flatMap(repo =>
      [repo.path, ...(repo.checkoutPaths ?? [])].map(path => resolve(project.path, path)),
    ),
    ...(project.extraRepos ?? []).map(extra => extra.path),
  ]);
  return async folder => {
    const root = [...roots, ...Object.keys(trees)]
      .filter(root => folder === root || folder.startsWith(`${root}/`))
      .sort((a, b) => b.length - a.length)[0];
    return root === undefined ? undefined : `${trees[root] ?? root}/.git`;
  };
}
