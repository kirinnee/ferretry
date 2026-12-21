/**
 * Git's canonical common directory decides which registered repository a checkout belongs to: one of a project's own
 * repositories, or one of its repositories from elsewhere (`extraRepos`). A work tree of either shares its common directory.
 */
import { join } from 'node:path';
import {
  type ProjectInfo,
  projectCommonDirectories,
  projectOwningCommon,
  repoCommonDirectories,
  repoIsIncomplete,
} from '@ferretry/plugin-projects/contract';
import type { GitAccountId } from '../../contract/index.ts';

export type CommonDirectory = (folder: string) => Promise<string | undefined>;

export interface FolderAccount {
  readonly account: GitAccountId;
  readonly project: string;
  readonly available: boolean;
  readonly repo?: NonNullable<ProjectInfo['repos']>[number];
}

/**
 * A checkout that two or more configured projects (or two accounts of one project) still claim after the shared ownership rule
 * has spoken. `projects` names each of them. A launch REFUSES on it; every other reader treats it as "no account".
 */
export interface FolderConflict {
  readonly conflict: readonly string[];
}

const plain = (folder: string): string => folder.replace(/\/+$/u, '') || '/';

/**
 * Match actual Git identity to registered repositories, including worktrees anywhere on disk and every clone a grouped
 * repository holds. Plain folders and group-shaped names prove nothing. A repository from elsewhere is judged by the same
 * rule and takes the project's first account (it names none of its own). Ambiguous ownership is refused. A missing account keeps
 * its link for no-identity SSH.
 *
 * A project that HOLDS the repository (it is the project's own Git repository, or one given to it from elsewhere) outranks a
 * project that merely lists it in a scan: the listing is dropped, so a repository a home-folder project's scan reaches belongs
 * to whoever really holds it. A holder with no account answers no account, never the enclosing project's. Two holders, or scan
 * rows of two projects with no holder, stay ambiguous.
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
  const decided = await decideAccountForFolder(folder, projects, exists, commonDirectory);
  return decided !== undefined && 'conflict' in decided ? undefined : decided;
}

/**
 * {@link accountForFolder}, but a checkout that stays claimed by several configured projects is SAID (`conflict`, the claimants'
 * names) instead of being answered like a folder no project knows. When several projects match, the project that owns the
 * checkout is chosen FIRST by the one shared ownership rule (`projectOwningCommon`: its own repository, then the deepest
 * folder) and only then is the account chosen from that project's rows; an owner that rule cannot name (it depends on the order
 * the projects are listed in) leaves the conflict standing.
 */
export async function decideAccountForFolder(
  folder: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
  commonDirectory: CommonDirectory,
): Promise<FolderAccount | FolderConflict | undefined> {
  const found = await commonDirectory(folder);
  if (found === undefined) return undefined;
  const common = plain(found);
  const matches: FolderAccount[] = [];
  /** The project each match came from (by reference: an id is not trusted to be unique here). */
  const sources = new Map<FolderAccount, ProjectInfo>();
  const push = (project: ProjectInfo, match: FolderAccount): void => {
    matches.push(match);
    sources.set(match, project);
  };
  /** The projects that hold this repository for real, and those of them that matched an account. */
  const holders = new Set<string>();
  const matched = new Set<string>();
  for (const project of projects) {
    if (project.git !== undefined && plain(project.git.commonDirectory) === common) holders.add(project.id);
    if (
      (project.extraRepos ?? []).some(
        extra => plain(extra.commonDirectory) === common || plain(join(extra.path, '.git')) === common,
      )
    )
      holders.add(project.id);
  }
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
      matched.add(project.id);
      push(project, {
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
      matched.add(project.id);
      push(project, { account: first as GitAccountId, project: project.id, available: exists(first) });
    }
  }
  // A real holder beats a scan listing, and a holder that names no account leaves the folder with none.
  if ([...holders].some(holder => !matched.has(holder))) return undefined;
  // Ownership is decided among EVERY project that lists the repository, before any account is looked up: the owner the shared
  // rule names (the same in either listing order) with no account of its own leaves the folder with none, so it pushes on the
  // owner's own Git setup and never on the identity of a broader project whose scan only lists a work tree of it.
  if (holders.size <= 1) {
    const listing = projects.filter(project => projectCommonDirectories(project).has(common));
    const decided = listing.length > 1 ? projectOwningCommon(listing, common) : undefined;
    if (
      decided !== undefined &&
      !matched.has(decided.id) &&
      projectOwningCommon([...listing].reverse(), common)?.id === decided.id
    )
      return undefined;
  }
  const standing = holders.size === 0 ? matches : matches.filter(match => holders.has(match.project));
  const claimants = [...new Set(standing.flatMap(match => sources.get(match) ?? []))];
  const names = (claiming: readonly ProjectInfo[]): readonly string[] => claiming.map(project => project.name);
  let owner: ProjectInfo | undefined = claimants[0];
  // Two projects that each HOLD the repository are not a question of depth: it was given to both.
  if (holders.size > 1) return { conflict: names(claimants) };
  if (claimants.length > 1) {
    owner = projectOwningCommon(claimants, common);
    // An owner that flips when the list is read the other way round was only the first listed: nobody has decided it.
    if (owner === undefined || projectOwningCommon([...claimants].reverse(), common)?.id !== owner.id)
      return { conflict: names(claimants) };
  }
  const own = standing.filter(match => sources.get(match) === owner);
  const first = own[0];
  if (first === undefined) return undefined;
  if (own.some(match => match.account !== first.account)) return { conflict: names(claimants) };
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
