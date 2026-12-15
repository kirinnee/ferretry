/**
 * Which Git account a folder pushes and signs as: the ONE place that decides it (r9 B4). Folder, then the project that
 * holds it (the longest project path that is the folder or an ancestor of it), then:
 *
 * 1. the repository the folder is inside (the longest repository path), and that repository's own `account` when it
 *    names one;
 * 2. else the project's FIRST linked account.
 *
 * A folder OUTSIDE the project folder that is one of the project's work trees (`<home>-worktrees/<name>-<id8>/<tree>`, the
 * group Ferrets makes) is that project's too (P7): it is judged by the group's name (a string, no disk), and its account is
 * the project's first (a path there does not say which repository the tree came from).
 *
 * Never a substitution: a named account that no longer exists (a link outlives its account, B5) answers nothing, so a
 * push is not silently made as somebody else. Strings only: no disk is read, and a folder reached through a link is
 * judged by the spelling it was given.
 */
import { projectGroup } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccountId } from '../../contract/index.ts';

const plain = (path: string): string => (path.length > 1 ? path.replace(/\/+$/u, '') : path);
const holds = (root: string, folder: string): boolean =>
  root === '/' || folder === root || folder.startsWith(`${root}/`);

/** Whether `folder` is in the project's work-tree group: a folder named `<anything>-<id8>` (or `<id8>`) directly inside a `*-worktrees` folder. */
function inWorktreeGroup(folder: string, project: ProjectInfo): boolean {
  const group = projectGroup(project);
  const tag = group.slice(group.lastIndexOf('-') + 1);
  const parts = folder.split('/');
  return parts.some(
    (part, at) => at > 0 && (parts[at - 1] ?? '').endsWith('-worktrees') && (part === tag || part.endsWith(`-${tag}`)),
  );
}

export interface FolderAccount {
  readonly account: GitAccountId;
  /** The project the folder is in. */
  readonly project: string;
  /** The repository the folder is inside, when the project records one (B9: where `gh` is pointed). */
  readonly repo?: NonNullable<ProjectInfo['repos']>[number];
}

function named(
  account: string | undefined,
  project: string,
  exists: (account: string) => boolean,
): FolderAccount | undefined {
  if (account === undefined || !exists(account)) return undefined;
  return { account: account as GitAccountId, project };
}

export function accountForFolder(
  folderPath: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
): FolderAccount | undefined {
  const folder = plain(folderPath);
  let project: ProjectInfo | undefined;
  let held = '';
  for (const candidate of projects) {
    // A repository from elsewhere belongs to its project exactly as the project's own folder does.
    for (const place of [candidate.path, ...(candidate.extraRepos ?? []).map(extra => extra.path)]) {
      if (!holds(plain(place), folder)) continue;
      if (project === undefined || plain(place).length > held.length) {
        project = candidate;
        held = plain(place);
      }
    }
  }
  if (project === undefined) {
    const grouped = projects.find(candidate => inWorktreeGroup(folder, candidate));
    return grouped === undefined ? undefined : named(grouped.accounts?.[0], grouped.id, exists);
  }
  const root = plain(project.path);
  let repo: NonNullable<ProjectInfo['repos']>[number] | undefined;
  for (const candidate of project.repos ?? []) {
    const at = candidate.path === '.' ? root : `${root}/${candidate.path}`;
    if (!holds(at, folder)) continue;
    if (repo === undefined || candidate.path.length > repo.path.length) repo = candidate;
  }
  const found = named(repo?.account ?? project.accounts?.[0], project.id, exists);
  return found === undefined ? undefined : { ...found, ...(repo === undefined ? {} : { repo }) };
}
