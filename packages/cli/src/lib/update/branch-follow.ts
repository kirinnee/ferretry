/** A release tag, `v<major>.<minor>.<patch>` with an optional pre-release or build part: an explicit pin, never a branch. */
const VERSION_TAG = /^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/u;

/** A branch name as it is written in a flake source: path parts of letters, digits, `.`, `_` and `-`. */
const BRANCH_NAME = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u;

/**
 * The two ways our own repository is named in a Nix profile element's source:
 * `github:<owner>/<repo>/<branch>` and `git+https://github.com/<owner>/<repo>?ref=<branch>`.
 */
type BranchSourceKind = 'github' | 'git';

/** A profile element's source that names a branch of our repository. */
export interface BranchSource {
  readonly kind: BranchSourceKind;
  /** The repository part, without the branch: `github:<owner>/<repo>` or `git+https://github.com/<owner>/<repo>`. */
  readonly base: string;
  readonly ref: string;
}

/** `github:<owner>/<repo>` → `<owner>/<repo>`. */
const slugOf = (repository: string): string => repository.replace(/^github:/u, '');

/** The git form's repository part for a product flake `github:<owner>/<repo>`. */
const gitBase = (repository: string): string => `git+https://github.com/${slugOf(repository)}`;

/** Nix writes a slash in a branch as `%2F` in the source it records; the branch is the decoded name. */
function decoded(written: string): string | undefined {
  try {
    return decodeURIComponent(written);
  } catch {
    return undefined;
  }
}

function isBranch(ref: string | undefined): ref is string {
  if (ref === undefined || ref.startsWith('refs/')) return false;
  if (!BRANCH_NAME.test(ref) || ref.includes('..')) return false;
  return !/^[a-f0-9]{40}$/u.test(ref) && !VERSION_TAG.test(ref);
}

/**
 * Whether a Nix profile element FOLLOWS A BRANCH of this repository, and which one.
 *
 * `nix profile install github:<owner>/<repo>/rebuild/preview#v5` and
 * `nix profile install 'git+https://github.com/<owner>/<repo>?ref=rebuild/preview#v5'` record their source as typed.
 * It names a branch, which moves, so the element can be updated by asking for the branch again. A bare product
 * source, a revision pin (40 hex), a version tag (`v<semver>`), a fork or anything with another query is NOT a
 * branch: those keep the rules they always had. The git form may write the branch as `refs/heads/<branch>`.
 *
 * Pure: the answer is the source's parts or `undefined`.
 */
export function branchSource(source: string, repository: string): BranchSource | undefined {
  if (source.startsWith(`${repository}/`)) {
    const ref = decoded(source.slice(repository.length + 1));
    return isBranch(ref) ? { kind: 'github', base: repository, ref } : undefined;
  }
  const base = gitBase(repository);
  for (const repo of [base, `${base}.git`]) {
    if (!source.startsWith(`${repo}?ref=`)) continue;
    const written = decoded(source.slice(repo.length + '?ref='.length));
    const ref = written?.startsWith('refs/heads/') === true ? written.slice('refs/heads/'.length) : written;
    return isBranch(ref) ? { kind: 'git', base: repo, ref } : undefined;
  }
  return undefined;
}

/** The branch name, for callers that only need to know whether a source follows one. */
export const branchOf = (source: string, repository: string): string | undefined =>
  branchSource(source, repository)?.ref;

/** The https address of a followed repository, for asking git about its branches. */
export function repositoryUrl(branch: Pick<BranchSource, 'kind' | 'base'>): string {
  return branch.kind === 'github'
    ? branch.base.replace(/^github:/u, 'https://github.com/')
    : branch.base.replace(/^git\+https:/u, 'https:').replace(/\.git$/u, '');
}

/** The immutable reference of one revision of that branch's repository: what `nix eval` and `nix profile install` take. */
export function revisionReference(branch: Pick<BranchSource, 'kind' | 'base' | 'ref'>, revision: string): string {
  return branch.kind === 'github' ? `${branch.base}/${revision}` : `${branch.base}?ref=${branch.ref}&rev=${revision}`;
}

/**
 * The revision a profile element is locked to, from the locked `url` that `nix profile list --json` gives:
 * `github:<owner>/<repo>/<40-hex>?narHash=…`, or `git+https://github.com/<owner>/<repo>?ref=…&rev=<40-hex>`.
 * `undefined` for anything else, and for a lock of another repository.
 */
export function lockedRevision(
  url: string | undefined,
  branch: Pick<BranchSource, 'kind' | 'base'>,
): string | undefined {
  if (url === undefined) return undefined;
  if (branch.kind === 'github') {
    if (!url.startsWith(`${branch.base}/`)) return undefined;
    return /^([a-f0-9]{40})(?:[?#].*)?$/u.exec(url.slice(branch.base.length + 1))?.[1];
  }
  const [path = '', query = ''] = url.split('?', 2);
  if (path !== branch.base && path !== `${branch.base}.git`) return undefined;
  const found = query
    .split('&')
    .map(part => /^rev=([a-f0-9]{40})$/u.exec(part)?.[1])
    .find(rev => rev !== undefined);
  return found;
}

/** The program a path stands for: the Nix store package it lives in (a wrapper and what it runs are one package), else the path. */
export const programRoot = (path: string): string => /^\/nix\/store\/[^/]+/u.exec(path)?.[0] ?? path;

/** A revision as a person reads it: the first seven characters. */
export const shortRevision = (revision: string): string => revision.slice(0, 7);
