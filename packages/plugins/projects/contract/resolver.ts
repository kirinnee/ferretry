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
 * | 8a | there is no C, and a non-home project holds the folder by path: judged are its repository AT the folder (Git could not be read there), else those BELOW it, else (none below that another project links) ALL of them, attached ones too. One that another project owns by lines 1-6 is not counted | the path holder (`path`) | the ONE account they all have; the project's first account when it has no repository yet; none when none has one; several when they differ; unlisted when such a row is cut at its cap |
 * | 8b | there is no C, 8a gives none, the folder is not the home folder or above, and repositories with an account of any project stand below it | the path holder, if any (`path`) | linked-below: none is lent, and a push to a linked repository is closed there |
 * | 8  | nobody names C (or there is no C): a project holds the folder by path (its named worktree folder, else the deepest folder or attached repository) | it (`path`) | none |
 * | 9  | nothing holds it                                                             | none (`none`)                   | none                                     |
 *
 * Not reached, declared: the home folder itself and above, and any folder outside every linked project with no linked repository below it.
 * They are line 8 or 9 and get none, so a ferret there pushes as the owner, also to a linked repository it walks to.
 *
 * "None" for an account is owner Q7: the ferret pushes on the owner's own Git setup, unchecked, exactly as outside Ferretry. Only
 * an unlisted answer (line 7, and 8a with a row cut at its cap) withholds every identity. What Git gets is fixed at the start, so where 8a says
 * several and 8b linked-below nobody guesses: the owner's setup stays and every push to a linked repository is closed. Line 7 only when NO project names the repository: a known owner with no account is line 1-6 and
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
  | { readonly kind: 'unlisted'; readonly project: T }
  /** Line 8a: the project's repositories do not all have the same account, and nobody guesses. */
  | { readonly kind: 'several'; readonly project: T }
  /** Line 8b: linked repositories stand below a folder that gets no account. */
  | { readonly kind: 'linked-below' };

export interface FolderDecision<T extends OwningProject> {
  /** The owning project; `undefined` on line 9 and when the owner is ambiguous (`claimants` then names every tied project). */
  readonly project: T | undefined;
  readonly via: OwnershipVia;
  /** The projects tied on the deciding line: `[project]` when one owns it, two or more when ambiguous, none on lines 7-9. */
  readonly claimants: readonly T[];
  /** The owner's scan row or attached repository that names C (the first, for a row); `undefined` on lines 7-9. */
  readonly repo: NonNullable<T['repos']>[number] | NonNullable<T['extraRepos']>[number] | undefined;
  readonly account: FolderAccount<T>;
  /** Lines 8a and 8b: the repositories the folder was judged by, each with the account it has. Empty on every other line. */
  readonly below: readonly RepoBelow[];
}

/** A repository that a folder in none itself was judged by. */
export interface RepoBelow {
  /** A scan row (its path relative to the project), or one attached from elsewhere (its path absolute). */
  readonly repo: Omit<ProjectRepo, 'account'>;
  /** Its folder (the first one, when the project holds several checkouts of it). */
  readonly folder: string;
  /** Its pin, else the project's first account; `undefined` when it has none. */
  readonly account: string | undefined;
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

/** Whether the project's folder is the owner's home folder, or above it. */
const isHomeProject = (project: OwningProject, home: string | undefined): boolean =>
  home !== undefined && atOrUnder(plain(home), plain(project.path));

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
  if (isHomeProject(project, home))
    return main ? { rank: 2, via: 'home-main-checkout', rows } : { rank: 1, via: 'home-listed', rows };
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

interface HeldRepo extends Omit<RepoBelow, 'folder'> {
  readonly checkouts: readonly string[];
  readonly commons: readonly string[];
}

/** Every repository a project names, with where it stands: its scan rows and the ones attached from elsewhere. */
const heldRepos = (project: OwningProject): readonly HeldRepo[] => {
  const root = plain(project.path);
  const first = project.accounts?.[0];
  const rows = project.repos ?? [];
  // The project's own folder is a repository no scan has listed yet.
  const unscanned = project.git !== undefined && !rows.some(repo => repo.path === '.') ? [{ path: '.' }] : [];
  const repos: readonly ProjectRepo[] = [...unscanned, ...rows];
  return [
    ...repos.map(repo => ({
      repo,
      account: repo.account ?? first,
      checkouts: [repo.path, ...(repo.checkoutPaths ?? [])].map(rel =>
        rel === '.' ? root : `${root === '/' ? '' : root}/${rel}`,
      ),
      commons: rowCommonDirectories(project, repo),
    })),
    ...(project.extraRepos ?? []).map(extra => ({
      repo: extra,
      account: first,
      checkouts: [plain(extra.path)],
      commons: [plain(extra.commonDirectory), gitOf(extra.path, '.')],
    })),
  ];
};

const strictlyBelow = (path: string, folder: string): boolean => path !== folder && atOrUnder(path, folder);

/** The ones no other project owns (lines 1-6): such a one is that project's, it neither counts here nor gives its account. */
const ownedBy = <T extends OwningProject>(
  projects: readonly T[],
  holder: T,
  held: readonly HeldRepo[],
  home: string | undefined,
): readonly HeldRepo[] => {
  if (held.length === 0) return [];
  // Asked again only for a repository somebody else names too: a project can hold hundreds of checkouts.
  const elsewhere = projects.filter(each => each !== holder).map(projectCommonDirectories);
  return held.filter(({ checkouts, commons }) =>
    commons.every(
      common =>
        !elsewhere.some(names => names.has(common)) ||
        decideFolder({ projects, folder: checkouts[0] ?? '/', commonDirectory: common, home }).project === holder,
    ),
  );
};

const accountOfAll = <T extends OwningProject>(holder: T, repos: readonly RepoBelow[]): FolderAccount<T> => {
  // A project with no repository yet: the first one it gets will have the project's first account.
  const [first, ...others] = new Set(repos.length === 0 ? [holder.accounts?.[0]] : repos.map(each => each.account));
  if (others.length > 0) return { kind: 'several', project: holder };
  if (first === undefined) return { kind: 'none' };
  // More clones than the row names: which of them the folder holds is not known, so nothing is said to be "all of them".
  return repos.some(each => repoIsIncomplete(each.repo))
    ? { kind: 'unlisted', project: holder }
    : { kind: 'linked', account: first };
};

/** Lines 8a and 8b: a folder in no repository (or one Git could not read), held by path by `holder` or by nobody. */
const decidePlainFolder = <T extends OwningProject>(
  projects: readonly T[],
  holder: T | undefined,
  folder: string,
  home: string | undefined,
): { readonly account: FolderAccount<T>; readonly below: readonly RepoBelow[] } => {
  const answer = (account: FolderAccount<T>, repos: readonly HeldRepo[]) => ({
    account,
    below: repos.map(({ repo, account: its, checkouts }) => ({ repo, account: its, folder: checkouts[0] ?? folder })),
  });
  const owner = holder === undefined || isHomeProject(holder, home) ? undefined : holder;
  const held = owner === undefined ? [] : heldRepos(owner);
  const at = held.filter(each => each.checkouts.includes(folder));
  const near =
    at.length > 0 ? at : held.filter(each => each.checkouts.some(checkout => strictlyBelow(checkout, folder)));
  const own = owner === undefined ? [] : ownedBy(projects, owner, near, home);
  if (owner !== undefined && own.length > 0) {
    const account = accountOfAll(owner, own);
    if (account.kind !== 'none') return answer(account, own);
  }
  const linked =
    home !== undefined && atOrUnder(plain(home), folder)
      ? []
      : projects.flatMap(project =>
          ownedBy(
            projects,
            project,
            heldRepos(project).filter(
              each =>
                each.account !== undefined && each.checkouts.some(checkout => strictlyBelow(checkout, folder)),
            ),
            home,
          ),
        );
  if (linked.length > 0) return answer({ kind: 'linked-below' }, linked);
  if (owner === undefined || own.length > 0) return answer({ kind: 'none' }, []);
  const all = ownedBy(projects, owner, held, home);
  const account = accountOfAll(owner, all);
  return answer(account, account.kind === 'none' ? [] : all);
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
        below: [],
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
      below: [],
    };
  }
  const holder = projectHoldingFolder(projects, folder);
  // Lines 8a and 8b: only where there is no repository at all. One that nobody names yet stays lines 7 and 8.
  if (common === undefined)
    return {
      project: holder,
      via: holder === undefined ? 'none' : 'path',
      claimants: [],
      repo: undefined,
      ...decidePlainFolder(projects, holder, folder, home),
    };
  // Line 7: a repository nobody names, inside a project whose scan was cut short, is most likely one of its unlisted clones.
  const capped = projects.find(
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
    below: [],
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
