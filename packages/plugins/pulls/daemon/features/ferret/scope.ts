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
 * `folder` is the ferret's real work folder. The project is the one the shared resolver names (it holds the folder, or owns the
 * common directory of the managed worktree it stands in); the repository is the deepest one of that project holding it, else the
 * one whose common directory it shares, else the project's only repository. The account is the repository's own, else the project's
 * first, and it must still exist.
 */
export function scopeOfFolder(
  folder: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
  /** The managed worktrees (path → repository common directory) so a checkout outside the project folder still joins it. */
  worktrees: readonly { readonly path: string; readonly commonDirectory: string }[] = [],
): ScopeVerdict {
  const at = plain(folder);
  // A managed worktree (anywhere on the disk) is known by its repository's common directory.
  const common = worktrees.find(tree => holds(plain(tree.path), at))?.commonDirectory;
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
  // A work tree outside the folder is still its repository's: matched by the common directory the row records.
  const byCommon =
    held !== undefined || common === undefined
      ? undefined
      : repos.find(candidate => repoCommonDirectories(root, candidate).includes(plain(common)));
  // A repository from elsewhere (its folder, or a work tree of it) names no account of its own: the project's first.
  const extra = (project.extraRepos ?? []).find(
    candidate =>
      holds(plain(candidate.path), at) || (common !== undefined && plain(candidate.commonDirectory) === plain(common)),
  );
  const only = repos.filter(candidate => repoOfRemote(candidate.remote) !== undefined);
  const chosen = held ?? byCommon ?? extra ?? (only.length === 1 ? only[0] : undefined);
  const named = (chosen !== undefined && 'account' in chosen ? chosen.account : undefined) ?? project.accounts?.[0];
  if (named === undefined || !exists(named)) return { ok: false, why: 'no-account' };
  const repo = repoOfRemote(chosen?.remote);
  if (repo === undefined) return { ok: false, why: 'no-repo' };
  return { ok: true, scope: { project: project.id, account: named, repo: { provider: 'github', ...repo } } };
}
