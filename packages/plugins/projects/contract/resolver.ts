import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ExtraRepo, ProjectRepo } from './repos.ts';
import { type HoldingProject, projectHoldingFolder } from './membership.ts';
import type { ProjectInfo } from './wire.ts';

/**
 * THE ONE OWNERSHIP RULE: which project a folder is in, and which Git account a ferret there gets. Every surface reads it here
 * ({@link decideFolder}): the Projects port (and through it Tools), the archive start check, the launch roots, Git accounts (the
 * launch, `gh`, the push check, merge consent), Pulls and Board's parent inheritance. None of them ranks projects on its own.
 *
 * Inputs: the folder; its Git common directory C (absent outside a repository, or when Git could not be read); `home`, the owner's
 * home folder; and every project's facts: the repositories attached to it from elsewhere (`extraRepos`), its own root repository
 * (`git`, or `<folder>/.git`), its scan rows (each checkout a row lists is the MAIN checkout of C when its own `.git` is C, or a
 * LINKED work tree when it only names C through `commonDirectories`; a row cut at its cap is incomplete), whether it is the HOME
 * project (its folder is `home` or above), its linked accounts (the first is its default, owner Q2: picked by hand per project)
 * and each scan row's pin (`account`).
 *
 * The first line that matches decides.
 *
 * | #  | When                                                                         | Owner (`via`)                   | Account                                  |
 * | -- | ---------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------- |
 * | 1  | C is a repository attached from elsewhere to ONE project                     | it (`attached`)                 | its first account; none when unset       |
 * | 1x | C is attached to two or more projects (it was given to both)                 | none (ambiguous)                | conflict if any is linked, else none     |
 * | 2  | C is a project's own root repository                                         | it (`root`)                     | row pin, else first account, else none   |
 * | 3  | a non-home project's scan lists the main checkout of C                       | it (`main-checkout`)            | row pin, else first account, else none   |
 * | 4  | a non-home project's scan lists C only through a linked work tree            | it (`listed`)                   | row pin, else first account, else none   |
 * | 5  | the home project's scan lists the main checkout of C                         | it (`home-main-checkout`)       | row pin, else first account, else none   |
 * | 6  | the home project's scan lists C only through a linked work tree              | it (`home-listed`)              | row pin, else first account, else none   |
 * | 6t | within one of lines 2-6, several projects: the deepest that holds the FOLDER by path, then the deepest folder; an exact tie is ambiguous (as 1x) |  |  |
 * | 6c | the owner's rows that name C pin two different accounts                      | the owner                       | conflict                                 |
 * | 7  | nobody names C, and a project with a linked account that holds the folder by path has a scan row cut at its cap (an unlisted clone) | the path holder (`path`) | unlisted: no identity at all |
 * | 8  | nobody names C (or there is no C): a project holds the folder by path (its named worktree folder, else the deepest folder or attached repository) | it (`path`) | none |
 * | 9  | nothing holds it                                                             | none (`none`)                   | none                                     |
 *
 * "None" for an account is owner Q7: the ferret pushes on the owner's own Git setup, unchecked, exactly as outside Ferretry. Only
 * line 7 withholds every identity, and only when NO project names the repository: a known owner with no account is line 1-6 and
 * pushes as Q7 says (Q1's home folder plus repositories from elsewhere is lines 1, 5 and 6). Path containment never outranks a
 * project that names C: a work tree made by hand under a broad folder is the repository's, wherever it stands.
 *
 * Pure and total: the caller reads Git (and is free to memoize it) and hands the answer in.
 */

/** What owning a repository needs of a project: the facts a folder can be matched to. A {@link ProjectInfo} is one. */
export interface OwningProject extends HoldingProject {
  readonly name?: string;
  readonly git?: ProjectInfo['git'] | undefined;
  readonly accounts?: readonly string[] | undefined;
  readonly repos?: readonly ProjectRepo[] | undefined;
  readonly extraRepos?:
    | readonly (Pick<ExtraRepo, 'path' | 'commonDirectory'> &
        Partial<Pick<ExtraRepo, 'remote' | 'provider' | 'via' | 'viaPort'>>)[]
    | undefined;
}

const plain = (folder: string): string => folder.replace(/\/+$/u, '') || '/';
const atOrUnder = (folder: string, root: string): boolean =>
  folder === root || folder.startsWith(root === '/' ? '/' : `${root}/`);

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

/** Every Git common directory a project names, normalised: its own folder's, each repository row's, each repository from elsewhere's. */
export const projectCommonDirectories = (project: OwningProject): ReadonlySet<string> =>
  new Set([
    ...(project.git === undefined ? [] : [plain(project.git.commonDirectory)]),
    gitOf(project.path, '.'),
    ...(project.repos ?? []).flatMap(repo => repoCommonDirectories(project.path, repo)),
    ...(project.extraRepos ?? []).flatMap(extra => [plain(extra.commonDirectory), gitOf(extra.path, '.')]),
  ]);

/** The table line a folder's owner was decided on. */
export type OwnershipVia =
  | 'attached'
  | 'root'
  | 'main-checkout'
  | 'listed'
  | 'home-main-checkout'
  | 'home-listed'
  | 'path'
  | 'none';

/** The Git account a ferret in the folder gets. `none` is owner Q7 (the owner's own Git setup, unchecked). */
export type FolderAccount<T> =
  | { readonly kind: 'linked'; readonly account: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'unlisted'; readonly project: T };

export interface FolderDecision<T extends OwningProject> {
  /** The owning project; `undefined` on line 9 and when the owner is ambiguous (`claimants` then names every tied project). */
  readonly project: T | undefined;
  readonly via: OwnershipVia;
  /** The projects tied on the deciding line: `[project]` when one owns it, two or more when ambiguous, none on lines 7-9. */
  readonly claimants: readonly T[];
  /** The owner's scan row or attached repository that names C (the first, for a row); `undefined` on lines 7-9. */
  readonly repo: NonNullable<T['repos']>[number] | NonNullable<T['extraRepos']>[number] | undefined;
  readonly account: FolderAccount<T>;
}

export interface FolderQuestion<T extends OwningProject> {
  readonly projects: readonly T[];
  readonly folder: string;
  /** The folder's Git common directory; `null`, `undefined` or `''` when it is in no repository or Git could not be read. */
  readonly commonDirectory: string | null | undefined;
  /** The owner's home folder: a project there or above is the HOME project. Absent, no project is. */
  readonly home?: string | undefined;
}

/**
 * Every common directory a project's scan row stands for. The project folder's own repository is the `.` row's, whether or not the
 * scan recorded it: a project rooted at a linked work tree names the main repository through `git.commonDirectory`, so a
 * `.` row (no `commonDirectories`, only the checkout's own `.git`) still stands for it and its pin is honoured.
 */
const rowCommonDirectories = (project: OwningProject, repo: ProjectRepo): readonly string[] => [
  ...new Set([
    ...repoCommonDirectories(project.path, repo),
    ...(repo.path === '.' && project.git !== undefined ? [plain(project.git.commonDirectory)] : []),
  ]),
];

/** The line (1-6, higher wins; 0 when it does not name C) a project names C on, with the rows that do. */
const lineOf = (
  project: OwningProject,
  common: string,
  home: string | undefined,
): { readonly rank: number; readonly via: OwnershipVia; readonly rows: readonly ProjectRepo[] } => {
  const rows = (project.repos ?? []).filter(repo => rowCommonDirectories(project, repo).includes(common));
  if (
    (project.extraRepos ?? []).some(
      extra => plain(extra.commonDirectory) === common || gitOf(extra.path, '.') === common,
    )
  )
    return { rank: 6, via: 'attached', rows };
  if (
    (project.git !== undefined && plain(project.git.commonDirectory) === common) ||
    gitOf(project.path, '.') === common
  )
    return { rank: 5, via: 'root', rows };
  if (rows.length === 0) return { rank: 0, via: 'none', rows };
  const main = rows.some(repo =>
    [repo.path, ...(repo.checkoutPaths ?? [])].some(checkout => gitOf(project.path, checkout) === common),
  );
  const isHome = home !== undefined && atOrUnder(plain(home), plain(project.path));
  if (isHome) return main ? { rank: 2, via: 'home-main-checkout', rows } : { rank: 1, via: 'home-listed', rows };
  return main ? { rank: 4, via: 'main-checkout', rows } : { rank: 3, via: 'listed', rows };
};

/** How deep a folder of the project (its own, or a repository attached from elsewhere) holds `folder`; -1 when none does. */
const holdDepth = (project: OwningProject, folder: string): number =>
  Math.max(
    -1,
    ...[project.path, ...(project.extraRepos ?? []).map(extra => extra.path)]
      .map(plain)
      .filter(root => atOrUnder(folder, root))
      .map(root => root.length),
  );

const accountOf = <T extends OwningProject>(
  owner: T,
  via: OwnershipVia,
  rows: readonly ProjectRepo[],
): FolderAccount<T> => {
  const first = owner.accounts?.[0];
  // A repository from elsewhere names no account of its own; a line with no row (a root repository never scanned) neither.
  const named = via === 'attached' || rows.length === 0 ? [first] : rows.map(repo => repo.account ?? first);
  const accounts = [...new Set(named.filter((id): id is string => id !== undefined))];
  if (accounts.length > 1) return { kind: 'conflict' };
  return accounts[0] === undefined ? { kind: 'none' } : { kind: 'linked', account: accounts[0] };
};

/** The decision table above, in code. */
export const decideFolder = <T extends OwningProject>(question: FolderQuestion<T>): FolderDecision<T> => {
  const { projects, home } = question;
  const folder = plain(question.folder);
  const common =
    question.commonDirectory === null || question.commonDirectory === undefined || question.commonDirectory === ''
      ? undefined
      : plain(question.commonDirectory);
  type Ranked = { readonly project: T; readonly key: readonly number[] } & ReturnType<typeof lineOf>;
  const ranked: Ranked[] =
    common === undefined
      ? []
      : projects.flatMap(project => {
          const line = lineOf(project, common, home);
          return line.rank === 0
            ? []
            : [{ project, ...line, key: [line.rank, holdDepth(project, folder), plain(project.path).length] }];
        });
  if (ranked.length > 0) {
    const above = (a: readonly number[], b: readonly number[]): number => {
      for (let at = 0; at < a.length; at += 1) if ((a[at] ?? 0) !== (b[at] ?? 0)) return (a[at] ?? 0) - (b[at] ?? 0);
      return 0;
    };
    const best = ranked.reduce((top, each) => (above(each.key, top.key) > 0 ? each : top));
    // Line 1x: a repository attached to two projects is not a question of depth. Line 6t: an exact tie is nobody's decision.
    const tied = ranked.filter(each =>
      best.via === 'attached' ? each.via === 'attached' : above(each.key, best.key) === 0,
    );
    const claimants = [...new Set(tied.map(each => each.project))];
    if (claimants.length > 1) {
      const linked = tied.some(each => accountOf(each.project, each.via, each.rows).kind !== 'none');
      return {
        project: undefined,
        via: best.via,
        claimants,
        repo: undefined,
        account: linked ? { kind: 'conflict' } : { kind: 'none' },
      };
    }
    const extra = (best.project.extraRepos ?? []).find(
      each => plain(each.commonDirectory) === common || gitOf(each.path, '.') === common,
    );
    return {
      project: best.project,
      via: best.via,
      claimants: [best.project],
      repo: best.via === 'attached' ? extra : best.rows[0],
      account: accountOf(best.project, best.via, best.rows),
    };
  }
  const holder = projectHoldingFolder(projects, folder);
  // Line 7: a repository nobody names, inside a project whose scan was cut short, is most likely one of its unlisted clones.
  const capped =
    common === undefined
      ? undefined
      : projects.find(
          project =>
            project.accounts?.[0] !== undefined &&
            holdDepth(project, folder) >= 0 &&
            (project.repos ?? []).some(repoIsIncomplete),
        );
  return {
    project: holder,
    via: holder === undefined ? 'none' : 'path',
    claimants: [],
    repo: undefined,
    account: capped === undefined ? { kind: 'none' } : { kind: 'unlisted', project: capped },
  };
};

/** The project a folder is in: {@link decideFolder}'s owner. For a caller that needs nothing else. */
export const projectOwningFolder = <T extends OwningProject>(
  projects: readonly T[],
  folder: string,
  commonDirectory: string | null | undefined,
  home?: string,
): T | undefined => decideFolder({ projects, folder, commonDirectory, home }).project;

/**
 * The owner's home folder with its links resolved: what the ownership table's home project is judged against. Projects' own
 * folders are resolved paths, so a home reached through a link (`/home` -> `/var/home`) must be resolved too, or one surface would
 * see the home project and another would not. Every daemon caller reads it here. A home that cannot be checked stays as named.
 */
export const resolvedHome = async (paths: Pick<KernelPorts['paths'], 'home' | 'checkDirectory'>): Promise<string> => {
  const home = paths.home();
  const checked = await paths.checkDirectory(home).catch(() => undefined);
  return checked?.ok === true ? checked.value.realPath : home;
};
