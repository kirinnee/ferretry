/** Git's canonical common directory decides which registered repository a checkout belongs to. */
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
 * Match actual Git identity to registered repositories, including worktrees anywhere on disk. Plain folders and
 * group-shaped names prove nothing. Ambiguous ownership is refused. A missing account keeps its link for no-identity SSH.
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
      if ((await commonDirectory(resolve(project.path, repo.path))) !== common) continue;
      const id = repo.account ?? project.accounts?.[0];
      if (id === undefined) continue;
      matches.push({ account: id as GitAccountId, project: project.id, available: exists(id), repo });
    }
  }
  const first = matches[0];
  if (first === undefined || matches.some(match => match.project !== first.project || match.account !== first.account))
    return undefined;
  return first;
}
