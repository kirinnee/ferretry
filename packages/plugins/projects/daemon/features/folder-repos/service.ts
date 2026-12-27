import { basename } from 'node:path';
import {
  type FolderRepo,
  type FolderReposAnswer,
  type ProjectInfo,
  type ProjectRepo,
  projectCommonDirectories,
  repoCommonDirectories,
} from '../../../contract/index.ts';
import { isHomeOrAbove, isAtOrUnder } from '../folders/fence.ts';

/** Git accounts' answer for the repositories asked (its port's shape, copied: the contracts never import each other). */
export interface ReachRows {
  readonly accounts: readonly {
    readonly id: string;
    readonly login: string;
    readonly cause?: 'signed-out' | 'limit' | 'unreachable' | 'forbidden';
    readonly reach: readonly ('push' | 'read' | 'none' | 'unknown')[];
  }[];
  readonly limitUntil?: string;
  readonly notAsked: number;
}

export type ReachOf = (
  repositories: readonly { readonly owner: string; readonly name: string }[],
) => Promise<ReachRows | undefined>;

/** The most repositories asked of GitHub for one folder (the 21st and later are "not asked", never "none"). */
const MAX_ASKED = 20;

const REMOTE = /^[a-z0-9.-]{1,253}\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u;

/**
 * `https://host/owner/name` (what a scan stores: never the remote as written) as `host/owner/name`. One that does not fit the plain-letter
 * pattern (an `@`, a `:`, a `?`: a token may sit in one) is LEFT OUT, so nothing but owner and name can ever leave.
 */
export const plainRemote = (remote: string | undefined): string | undefined => {
  if (remote === undefined) return undefined;
  const stripped = remote.replace(/^https:\/\//u, '');
  return REMOTE.test(stripped) ? stripped : undefined;
};

const NICKNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;

type ScanRow = Omit<ProjectRepo, 'account'>;

export interface FolderReposInput {
  /** The chosen folder, absolute and resolved. */
  readonly folder: string;
  readonly rows: readonly ScanRow[];
  readonly truncated: boolean;
  readonly projects: readonly ProjectInfo[];
  readonly home: string;
  readonly reach: ReachOf;
}

/** The project the folder is, or lies inside. The HOME project (its folder is the home or above) holds every folder: it is never named. */
const projectOf = (
  folder: string,
  projects: readonly ProjectInfo[],
  home: string,
): FolderReposAnswer['project'] | undefined => {
  const holding = projects
    .filter(
      project =>
        project.archivedAt === undefined &&
        isAtOrUnder(folder, project.path) &&
        // The home project holds every folder: it is named only when the folder IS it, never as "inside".
        (!isHomeOrAbove(project.path, home) || project.path === folder),
    )
    .toSorted((a, b) => b.path.length - a.path.length)[0];
  if (holding === undefined) return undefined;
  return { id: holding.id, name: holding.name, relation: holding.path === folder ? 'same' : 'inside' };
};

/**
 * Another project that already has this repository: the ONE ownership rule's facts (contract/resolver.ts), not a second one. A project names a
 * repository by its Git common directories (its own folder's `git`, each scan row's directories and checkouts, each attached repository), so a
 * project made just now and not scanned yet, a second clone or work tree of the row and a repository known by its common folder all count. The
 * HOME project lists everything below it and is left out, as is the project the folder itself is (that one is `project`).
 */
const ownerOf = (
  folder: string,
  row: ScanRow,
  projects: readonly ProjectInfo[],
  home: string,
  own: FolderReposAnswer['project'] | undefined,
): { readonly id: string; readonly name: string } | undefined => {
  const theirs = new Set(repoCommonDirectories(folder, row));
  for (const project of projects) {
    if (project.archivedAt !== undefined || isHomeOrAbove(project.path, home) || project.id === own?.id) continue;
    if ([...projectCommonDirectories(project)].some(directory => theirs.has(directory)))
      return { id: project.id, name: project.name };
  }
  return undefined;
};

export async function folderRepos(input: FolderReposInput): Promise<FolderReposAnswer> {
  const { folder, rows, projects, home } = input;
  const project = projectOf(folder, projects, home);
  const base: FolderRepo[] = rows.map(row => {
    const remote = plainRemote(row.remote);
    const owner = ownerOf(folder, row, projects, home, project);
    return {
      path: row.path,
      name: row.path === '.' ? basename(folder) : basename(row.path),
      ...(remote === undefined ? {} : { remote }),
      ...(row.provider === undefined ? {} : { provider: row.provider }),
      ...(row.via !== undefined && NICKNAME.test(row.via) ? { via: row.via } : {}),
      ...(owner === undefined ? {} : { project: owner }),
    };
  });
  // Ask Git accounts only about github.com repositories that belong to no other project, the first MAX_ASKED of them, the owner's account first
  // (that ordering is Git accounts' own rule: it gets the pairs and answers in its order).
  const askable = base
    .map((repo, index) => ({ repo, index }))
    .filter(({ repo }) => repo.remote?.startsWith('github.com/') === true && repo.project === undefined)
    .slice(0, MAX_ASKED);
  let limitUntil: string | undefined;
  let accountsNotAsked = 0;
  const withAccounts = [...base];
  if (askable.length > 0) {
    const pairs = askable.map(({ repo }) => {
      const [, owner = '', name = ''] = (repo.remote ?? '').split('/');
      return { owner, name };
    });
    const answer = await input.reach(pairs).catch(() => undefined);
    if (answer !== undefined) {
      limitUntil = answer.limitUntil;
      accountsNotAsked = answer.notAsked;
      askable.forEach(({ repo, index }, position) => {
        withAccounts[index] = {
          ...repo,
          accounts: answer.accounts.map(account => ({
            id: account.id,
            login: account.login,
            reach: account.reach[position] ?? 'unknown',
            ...(account.cause !== undefined && (account.reach[position] ?? 'unknown') === 'unknown'
              ? { cause: account.cause }
              : {}),
          })),
        };
      });
    }
  }
  return {
    folder,
    repos: withAccounts,
    truncated: input.truncated,
    accountsNotAsked,
    ...(limitUntil === undefined ? {} : { limitUntil }),
    ...(project === undefined ? {} : { project }),
  };
}
