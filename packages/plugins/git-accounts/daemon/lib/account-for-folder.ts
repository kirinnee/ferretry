/**
 * Git's canonical common directory decides which registered repository a checkout belongs to: one of a project's own
 * repositories, or one of its repositories from elsewhere (`extraRepos`). A work tree of either shares its common directory.
 */
import { resolve } from 'node:path';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccountId } from '../../contract/index.ts';

export type CommonDirectory = (folder: string) => Promise<string | undefined>;

export interface FolderAccount {
  readonly account: GitAccountId;
  readonly project: string;
  readonly available: boolean;
  readonly repo?: NonNullable<ProjectInfo['repos']>[number];
}

/**
 * Match actual Git identity to registered repositories, including worktrees anywhere on disk and every clone a grouped
 * repository holds (`checkoutPaths`). Plain folders and
 * group-shaped names prove nothing. A repository from elsewhere is judged by the same rule and takes the project's first
 * account (it names none of its own). Ambiguous ownership is refused. A missing account keeps its link for no-identity SSH.
 */
export async function accountForFolder(
  folder: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
  commonDirectory: CommonDirectory,
): Promise<FolderAccount | undefined> {
  const common = await commonDirectory(folder);
  if (common === undefined) return undefined;
  const matches: FolderAccount[] = [];
  for (const project of projects) {
    const repos = project.repos ?? [];
    const candidates = repos.some(repo => repo.path === '.') ? repos : [{ path: '.' }, ...repos];
    for (const repo of candidates) {
      const id = repo.account ?? project.accounts?.[0];
      if (id === undefined) continue;
      // A repository grouped from several clones stands for each of them: any one's common directory is this repository's.
      let owns = false;
      for (const checkout of new Set([repo.path, ...(repo.checkoutPaths ?? [])])) {
        owns = (await commonDirectory(resolve(project.path, checkout))) === common;
        if (owns) break;
      }
      if (!owns) continue;
      matches.push({ account: id as GitAccountId, project: project.id, available: exists(id), repo });
    }
    const first = project.accounts?.[0];
    if (first === undefined) continue;
    for (const extra of project.extraRepos ?? []) {
      if ((await commonDirectory(extra.path)) !== common) continue;
      matches.push({ account: first as GitAccountId, project: project.id, available: exists(first) });
    }
  }
  const first = matches[0];
  if (first === undefined || matches.some(match => match.project !== first.project || match.account !== first.account))
    return undefined;
  return first;
}
