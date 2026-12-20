/**
 * Git's canonical common directory decides which registered repository a checkout belongs to: one of a project's own
 * repositories, or one of its repositories from elsewhere (`extraRepos`). A work tree of either shares its common directory.
 */
import { join } from 'node:path';
import { type ProjectInfo, repoCommonDirectories, repoIsIncomplete } from '@ferretry/plugin-projects/contract';
import type { GitAccountId } from '../../contract/index.ts';

export type CommonDirectory = (folder: string) => Promise<string | undefined>;

export interface FolderAccount {
  readonly account: GitAccountId;
  readonly project: string;
  readonly available: boolean;
  readonly repo?: NonNullable<ProjectInfo['repos']>[number];
}

const plain = (folder: string): string => folder.replace(/\/+$/u, '') || '/';

/**
 * Match actual Git identity to registered repositories, including worktrees anywhere on disk and every clone a grouped
 * repository holds. Plain folders and group-shaped names prove nothing. A repository from elsewhere is judged by the same
 * rule and takes the project's first account (it names none of its own). Ambiguous ownership is refused. A missing account keeps
 * its link for no-identity SSH.
 *
 * ONE disk read, however many checkouts the projects hold: Git is asked for the FOLDER's common directory, and every project
 * answers from the directories its rows recorded (the same set the one project resolver reads), never by asking Git about each
 * of its checkouts. A checkout that moved since the project's last scan is learned by the next scan.
 */
export async function accountForFolder(
  folder: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
  commonDirectory: CommonDirectory,
): Promise<FolderAccount | undefined> {
  const found = await commonDirectory(folder);
  if (found === undefined) return undefined;
  const common = plain(found);
  const matches: FolderAccount[] = [];
  for (const project of projects) {
    const repos = project.repos ?? [];
    const candidates = repos.some(repo => repo.path === '.') ? repos : [{ path: '.' }, ...repos];
    for (const repo of candidates) {
      const id = repo.account ?? project.accounts?.[0];
      if (id === undefined) continue;
      // A repository grouped from several clones stands for each of them: any one's common directory is this repository's.
      const owned = new Set(repoCommonDirectories(project.path, repo));
      // The project folder's own repository is the "." row's, whether or not a scan listed it.
      if (repo.path === '.' && project.git !== undefined) owned.add(plain(project.git.commonDirectory));
      if (!owned.has(common)) continue;
      matches.push({
        account: id as GitAccountId,
        project: project.id,
        available: exists(id),
        repo: repo as FolderAccount['repo'],
      });
    }
    const first = project.accounts?.[0];
    if (first === undefined) continue;
    for (const extra of project.extraRepos ?? []) {
      if (plain(extra.commonDirectory) !== common && plain(join(extra.path, '.git')) !== common) continue;
      matches.push({ account: first as GitAccountId, project: project.id, available: exists(first) });
    }
  }
  const first = matches[0];
  if (first === undefined || matches.some(match => match.project !== first.project || match.account !== first.account))
    return undefined;
  return first;
}

/**
 * The project a folder sits INSIDE whose repository list is cut short (a grouped row holds more clones than it names, so a clone
 * past the cap matches nothing), when the folder matched no repository at all. Such a folder is not known to be foreign: it is
 * most likely one of the unlisted clones, which must not push as the host's own identity. `undefined` for a folder outside every
 * project, or inside one whose list is complete. Pure and cheap: no disk read.
 */
export function unlistedInProject(folder: string, projects: readonly ProjectInfo[]): ProjectInfo | undefined {
  const at = plain(folder);
  return projects.find(
    project =>
      project.accounts?.[0] !== undefined &&
      (at === plain(project.path) || at.startsWith(`${plain(project.path)}/`)) &&
      (project.repos ?? []).some(repoIsIncomplete),
  );
}
