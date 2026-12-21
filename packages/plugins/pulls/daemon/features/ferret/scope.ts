/**
 * Which project, repository and account a ferret's folder belongs to. Pure: the folder, the projects and the accounts
 * that still exist go in, a verdict comes out. A ferret only ever gets the project its OWN folder is in.
 */
import { type ProjectInfo, projectOwningFolder, repoCommonDirectories } from '@ferretry/plugin-projects/contract';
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

/**
 * `folder` is the ferret's real work folder and `common` its Git common directory (the folder's own Git identity, or the one a
 * managed worktree records; `undefined` outside a repository). The project is the one the shared resolver names (the owner of that
 * repository ahead of a project that merely contains the folder); the repository is the one of that project whose common directory
 * it shares, else the deepest one holding the folder, else the project's only repository. The account is the repository's own,
 * else the project's first, and it must still exist.
 */
/** The folder's Git common directory: its own, read from Git, else the one a managed worktree standing in it records. */
export const commonDirectoryFor = (
  folder: string,
  real: string | undefined,
  worktrees: readonly { readonly path: string; readonly commonDirectory: string }[] = [],
): string | undefined => real ?? worktrees.find(tree => holds(plain(tree.path), plain(folder)))?.commonDirectory;

export function scopeOfFolder(
  folder: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
  common?: string,
): ScopeVerdict {
  const at = plain(folder);
  const project = projectOwningFolder(projects, at, common);
  if (project === undefined) return { ok: false, why: 'no-project' };
  const root = plain(project.path);
  const repos = project.repos ?? [];
  let held: (typeof repos)[number] | undefined;
  for (const candidate of repos) {
    const where = candidate.path === '.' ? root : `${root}/${candidate.path}`;
    if (!holds(where, at)) continue;
    if (held === undefined || candidate.path.length > held.path.length) held = candidate;
  }
  // The folder's own repository answers before where it stands: a work tree made by hand anywhere is still its repository's.
  const byCommon =
    common === undefined
      ? undefined
      : repos.find(candidate => repoCommonDirectories(root, candidate).includes(plain(common)));
  // A repository from elsewhere (its folder, or a work tree of it) names no account of its own: the project's first. Its Git
  // identity answers before where the folder stands: a hand-made work tree of it inside the project folder is still ITS repository.
  const extras = project.extraRepos ?? [];
  const extraByCommon =
    common === undefined ? undefined : extras.find(candidate => plain(candidate.commonDirectory) === plain(common));
  const extra = extraByCommon ?? extras.find(candidate => holds(plain(candidate.path), at));
  const only = repos.filter(candidate => repoOfRemote(candidate.remote) !== undefined);
  const chosen = byCommon ?? extraByCommon ?? held ?? extra ?? (only.length === 1 ? only[0] : undefined);
  const named = (chosen !== undefined && 'account' in chosen ? chosen.account : undefined) ?? project.accounts?.[0];
  if (named === undefined || !exists(named)) return { ok: false, why: 'no-account' };
  const repo = repoOfRemote(chosen?.remote);
  if (repo === undefined) return { ok: false, why: 'no-repo' };
  return { ok: true, scope: { project: project.id, account: named, repo: { provider: 'github', ...repo } } };
}
