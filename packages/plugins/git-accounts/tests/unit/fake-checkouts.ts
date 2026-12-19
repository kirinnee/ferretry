/** Explicit Git identities for in-memory project fixtures; worktrees require an explicit mapping. */
import { resolve } from 'node:path';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { CommonDirectory } from '../../daemon/lib/account-for-folder.ts';

export function fakeCheckouts(
  projects: readonly Pick<ProjectInfo, 'path' | 'repos' | 'extraRepos'>[],
  trees: Record<string, string> = {},
): CommonDirectory {
  const roots = projects.flatMap(project => [
    project.path,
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
