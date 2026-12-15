/**
 * Which project, repository and account a ferret's folder belongs to. Pure: the folder, the projects and the accounts
 * that still exist go in, a verdict comes out. A ferret only ever gets the project its OWN folder is in.
 */
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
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
 * `folder` is the ferret's real work folder. The project is the deepest one holding it; the repository is the deepest one
 * of that project holding it, else the project's only repository. The account is the repository's own, else the project's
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
  let project: ProjectInfo | undefined;
  for (const candidate of projects) {
    if (!holds(plain(candidate.path), at)) continue;
    if (project === undefined || plain(candidate.path).length > plain(project.path).length) project = candidate;
  }
  if (project === undefined) {
    const common = worktrees.find(tree => holds(plain(tree.path), at))?.commonDirectory;
    project = common === undefined ? undefined : projects.find(candidate => candidate.git?.commonDirectory === common);
  }
  if (project === undefined) return { ok: false, why: 'no-project' };
  const root = plain(project.path);
  const repos = project.repos ?? [];
  let held: (typeof repos)[number] | undefined;
  for (const candidate of repos) {
    const where = candidate.path === '.' ? root : `${root}/${candidate.path}`;
    if (!holds(where, at)) continue;
    if (held === undefined || candidate.path.length > held.path.length) held = candidate;
  }
  const only = repos.filter(candidate => repoOfRemote(candidate.remote) !== undefined);
  const chosen = held ?? (only.length === 1 ? only[0] : undefined);
  const named = chosen?.account ?? project.accounts?.[0];
  if (named === undefined || !exists(named)) return { ok: false, why: 'no-account' };
  const repo = repoOfRemote(chosen?.remote);
  if (repo === undefined) return { ok: false, why: 'no-repo' };
  return { ok: true, scope: { project: project.id, account: named, repo: { provider: 'github', ...repo } } };
}
