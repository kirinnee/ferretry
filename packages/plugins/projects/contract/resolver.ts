import type { ExtraRepo, ProjectRepo } from './repos.ts';
import { type HoldingProject, projectHoldingFolder } from './membership.ts';
import type { ProjectInfo } from './wire.ts';

/**
 * THE ONE ANSWER TO "WHICH PROJECT IS THIS FOLDER IN?". A folder belongs to a project when the project HOLDS it (its folder, a
 * repository from elsewhere, or its worktree folder: {@link projectHoldingFolder}) or when the folder's Git common directory is
 * one the project OWNS: its own repository, a repository found inside it (every clone and linked work tree its row records), or
 * a repository from elsewhere. Board, Pulls and Tools read it here, so a ferret in an extra repository, or in a work tree of
 * one that sits anywhere on the disk, files under the same project on every surface (the archive start check, the launch roots
 * and Git accounts already did).
 *
 * Pure and total: the caller hands in the folder's common directory (it owns the disk and is free to memoize it).
 */

/** What owning a repository needs of a project: the facts a folder can be matched to. A {@link ProjectInfo} is one. */
export interface OwningProject extends HoldingProject {
  readonly git?: ProjectInfo['git'] | undefined;
  readonly repos?: readonly ProjectRepo[] | undefined;
  readonly extraRepos?: readonly Pick<ExtraRepo, 'path' | 'commonDirectory'>[] | undefined;
}

const plain = (folder: string): string => folder.replace(/\/+$/u, '') || '/';

/** `<folder>/.git`, for a checkout `rel` of the project folder (`.` is the folder itself). A contract reads no `node:path`. */
const gitOf = (folder: string, rel: string): string => {
  const base = plain(folder);
  const inside = rel === '.' ? base : `${base === '/' ? '' : base}/${rel}`;
  return `${inside === '/' ? '' : inside}/.git`;
};

/**
 * The common directories one repository row stands for. A row with its directories recorded answers with them and each
 * checkout's own `.git`; a row written before the scan recorded them is assumed to hold each checkout's own `.git`.
 */
export const repoCommonDirectories = (
  projectPath: string,
  repo: Pick<ProjectRepo, 'path' | 'checkoutPaths' | 'commonDirectories'>,
): readonly string[] => [
  ...new Set([
    ...[repo.path, ...(repo.checkoutPaths ?? [])].map(checkout => gitOf(projectPath, checkout)),
    ...(repo.commonDirectories ?? []).map(plain),
  ]),
];

/** Whether the row stands for fewer clones than the project folder holds: it was cut at its cap, so a clone past it is unlisted. */
export const repoIsIncomplete = (repo: Pick<ProjectRepo, 'checkouts' | 'checkoutPaths'>): boolean =>
  repo.checkouts !== undefined && repo.checkouts > (repo.checkoutPaths ?? []).length;

/** Every Git common directory a project owns, normalised: its own folder's, each repository row's, each repository from elsewhere's. */
export const projectCommonDirectories = (project: OwningProject): ReadonlySet<string> =>
  new Set([
    ...(project.git === undefined ? [] : [plain(project.git.commonDirectory)]),
    ...(project.repos ?? []).flatMap(repo => repoCommonDirectories(project.path, repo)),
    ...(project.extraRepos ?? []).flatMap(extra => [plain(extra.commonDirectory), gitOf(extra.path, '.')]),
  ]);

/**
 * Whether a project HOLDS the main checkout of this common directory for real, not just lists a work tree of it: a checkout its
 * scan names whose own `.git` is the directory, or a repository attached from elsewhere. A scan row that names the directory
 * only through a linked checkout (a work tree under a broad folder; its `.git` is a file pointing at the directory) does not.
 */
const holdsMainCheckout = (project: OwningProject, target: string): boolean =>
  (project.repos ?? []).some(repo =>
    [repo.path, ...(repo.checkoutPaths ?? [])].some(checkout => gitOf(project.path, checkout) === target),
  ) ||
  (project.extraRepos ?? []).some(
    extra => plain(extra.commonDirectory) === target || gitOf(extra.path, '.') === target,
  );

/**
 * The project that owns a Git common directory, or `undefined`. When several own it (a project that ENCLOSES another also lists
 * the inner one's repository in its scan), the one whose own repository it is wins, then the one whose scan holds the main
 * checkout (over a broad scan that only lists a work tree of it), then the deepest folder; list order only breaks a tie, so the
 * answer never depends on which project was registered first.
 */
export const projectOwningCommon = <T extends OwningProject>(
  projects: readonly T[],
  commonDirectory: string | null | undefined,
): T | undefined => {
  if (commonDirectory === null || commonDirectory === undefined || commonDirectory === '') return undefined;
  const target = plain(commonDirectory);
  let best: T | undefined;
  let rank = -1;
  for (const project of projects) {
    if (!projectCommonDirectories(project).has(target)) continue;
    const own = project.git !== undefined && plain(project.git.commonDirectory) === target;
    // Own repository outranks a held main checkout, and that outranks any depth: the folder lengths are far below 2^20.
    const tier = own ? 2 : holdsMainCheckout(project, target) ? 1 : 0;
    const score = tier * 2 ** 20 + plain(project.path).length;
    if (score > rank) {
      best = project;
      rank = score;
    }
  }
  return best;
};

/** Whether a project HOLDS this repository for real: its own folder's, or one it attached from elsewhere. A scan row is a listing, not a hold. */
const holdsRepository = (project: OwningProject, common: string): boolean =>
  (project.git !== undefined && plain(project.git.commonDirectory) === common) ||
  (project.extraRepos ?? []).some(
    extra => plain(extra.commonDirectory) === common || gitOf(extra.path, '.') === common,
  );

/**
 * The project a folder is in. Ownership of the folder's Git repository decides first, whatever the folder's path: the project that
 * HOLDS the repository (its own, or one attached from elsewhere), then the project whose SCAN lists it ({@link projectOwningCommon}:
 * its own repository, then the deepest folder, the very rule Git accounts use), so a work tree made by hand under a broad home
 * project is the repository's project, the one its Git account uses, whether or not the home project's own scan lists the checkout.
 * Only a folder whose repository nobody owns (or that is in no repository, or the caller read no Git: `null` or `undefined`)
 * falls to the project that holds the folder by path.
 */
export const projectOwningFolder = <T extends OwningProject>(
  projects: readonly T[],
  folder: string,
  commonDirectory: string | null | undefined,
): T | undefined => {
  const common = commonDirectory === null || commonDirectory === undefined ? '' : plain(commonDirectory);
  const explicit = common === '' ? [] : projects.filter(project => holdsRepository(project, common));
  return (
    projectOwningCommon(explicit, common) ??
    projectOwningCommon(projects, commonDirectory) ??
    projectHoldingFolder(projects, folder)
  );
};
