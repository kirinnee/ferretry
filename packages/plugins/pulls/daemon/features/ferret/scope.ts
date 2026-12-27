/**
 * Which project, repository and account a ferret's folder belongs to. Pure: the folder, the projects and the accounts
 * that still exist go in, a verdict comes out. A ferret only ever gets the project its OWN folder is in.
 */
import { decideFolder, type ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { RepoRef } from '../../../contract/index.ts';
import type { FerretPullWhy } from '../../../contract/index.ts';

const plain = (path: string): string => (path.length > 1 ? path.replace(/\/+$/u, '') : path);
const holds = (root: string, folder: string): boolean =>
  root === '/' || folder === root || folder.startsWith(`${root}/`);

/** `https://github.com/<owner>/<name>` (what Projects keeps as a repository's `remote`). */
const GITHUB_REMOTE = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/iu;

const repoOfRemote = (remote: string | undefined): Pick<RepoRef, 'owner' | 'name'> | undefined => {
  const match = GITHUB_REMOTE.exec(remote ?? '');
  return match?.[1] === undefined || match[2] === undefined ? undefined : { owner: match[1], name: match[2] };
};

export interface FerretScope {
  readonly project: string;
  readonly account: string;
  readonly repo: RepoRef;
}

export type ScopeVerdict =
  | { readonly ok: true; readonly scope: FerretScope }
  | { readonly ok: false; readonly why: Extract<FerretPullWhy, 'no-project' | 'no-account' | 'no-repo'> };

/** The folder's Git common directory: its own, read from Git, else the one a managed worktree standing in it records. */
export const commonDirectoryFor = (
  folder: string,
  real: string | undefined,
  worktrees: readonly { readonly path: string; readonly commonDirectory: string }[] = [],
): string | undefined => real ?? worktrees.find(tree => holds(plain(tree.path), plain(folder)))?.commonDirectory;

/** The project a folder is in, by the same rule. */
export const projectOfFolder = (
  folder: string,
  projects: readonly ProjectInfo[],
  common?: string,
  home?: string,
): ProjectInfo | undefined => decideFolder({ projects, folder: plain(folder), commonDirectory: common, home }).project;

/** Whether `folder` is `own` or stands in it, as text. A path with `..`, `.` or an empty part is no folder anybody stands in. */
export const standsIn = (own: string, folder: string): boolean =>
  !plain(folder)
    .slice(1)
    .split('/')
    .some(part => part === '' || part === '.' || part === '..') && holds(plain(own), plain(folder));

/**
 * The scope is the ONE ownership rule's answer (`decideFolder`, its decision table): when a project names the folder's repository
 * (table lines 1-6) the project, its row or attached repository and its account are the rule's, so the PR is read as the account
 * Git accounts gives the push. Only when nothing names the repository (lines 7-9: no Git identity was read, or the repository is
 * unlisted) does the project that holds the folder by path answer, and then the deepest of its rows holding the folder, else its
 * one repository with a GitHub remote, picks which PR to read (it reads, it pushes nothing); an unlisted clone of a capped scan
 * (line 7) is never read as anyone's.
 */
export function scopeOfFolder(
  folder: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
  common?: string,
  home?: string,
): ScopeVerdict {
  const at = plain(folder);
  const decided = decideFolder({ projects, folder: at, commonDirectory: common, home });
  const project = decided.project;
  if (project === undefined) return { ok: false, why: decided.claimants.length > 1 ? 'no-account' : 'no-project' };
  const repos = project.repos ?? [];
  const only = repos.filter(candidate => repoOfRemote(candidate.remote) !== undefined);
  let chosen: { readonly remote?: string | undefined; readonly account?: string | undefined } | undefined;
  let named: string | undefined;
  if (decided.via !== 'path') {
    chosen = decided.repo ?? (only.length === 1 ? only[0] : undefined);
    named = decided.account.kind === 'linked' ? decided.account.account : undefined;
  } else if (decided.account.kind !== 'unlisted') {
    const root = plain(project.path);
    let held: (typeof repos)[number] | undefined;
    for (const candidate of repos) {
      const where = candidate.path === '.' ? root : `${root}/${candidate.path}`;
      if (holds(where, at) && (held === undefined || candidate.path.length > held.path.length)) held = candidate;
    }
    chosen =
      held ??
      (project.extraRepos ?? []).find(candidate => holds(plain(candidate.path), at)) ??
      (only.length === 1 ? only[0] : undefined);
    named = chosen?.account ?? project.accounts?.[0];
  }
  if (named === undefined || !exists(named)) return { ok: false, why: 'no-account' };
  const repo = repoOfRemote(chosen?.remote);
  if (repo === undefined) return { ok: false, why: 'no-repo' };
  return { ok: true, scope: { project: project.id, account: named, repo: { provider: 'github', ...repo } } };
}
