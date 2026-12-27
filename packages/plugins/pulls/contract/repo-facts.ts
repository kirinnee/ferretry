/**
 * ONE repository's facts and WORDS, out of what the watch holds: the CI tab, the Overview card, the panel beside a chat and
 * `fy project status` all take this, so a ferret and a person read the same words. Pure; asks GitHub nothing.
 */
import type { WatchedCommit, WatchedRelease, WatchedRepo, WatchedRun } from './watch.ts';
import type { CiState } from './wire.ts';

/** The one CI word of a card, in a sentence ("CI passes"), and as a list row ("Passes"). */
export const CI_WORDS: Readonly<Record<CiState, { readonly card: string; readonly row: string }>> = {
  passing: { card: 'CI passes', row: 'Passes' },
  failing: { card: 'CI fails', row: 'Fails' },
  running: { card: 'CI runs', row: 'Runs' },
  queued: { card: 'CI waits', row: 'Waits' },
  cancelled: { card: 'CI cancelled', row: 'Cancelled' },
  none: { card: 'No CI', row: 'No CI' },
};
export const CI_NOT_READ = 'CI not read';

export const NO_COMMITS_WORD = 'No commits yet';
export const NO_RELEASE_WORD = 'No release';

/** A part of the watch: never read (say nothing), looked and empty, or read with something in it. */
export type PartState = 'unread' | 'empty' | 'read';

export interface RepoFacts {
  /** The default branch, when it was read. */
  readonly branch?: string;
  /** Main: `empty` = looked, no commit (word: "No commits yet"); `unread` = never read (say nothing). */
  readonly mainState: PartState;
  /** Main's newest commit, when there is one. */
  readonly commit?: WatchedCommit;
  /** CI of main as a code (`not-read` when it was not read) and its card word; one set of words for every surface. */
  readonly ci: { readonly code: CiState | 'not-read'; readonly word: string };
  readonly openPulls: number;
  /** Open PRs whose CI fails. */
  readonly failingPulls: number;
  /** `empty` = looked, none (word: "No release"); `unread` = never read (say nothing). */
  readonly releaseState: PartState;
  readonly release?: Required<Pick<WatchedRelease, 'tag'>> & WatchedRelease;
  /** Runs: `empty` = looked, none (Actions off or never used). */
  readonly runsState: PartState;
  /** Set when the latest look at any part did not answer: shown as "Not read since <since>" in place of the CI word; old facts stay. */
  readonly unread?: { readonly since: string; readonly code: string };
}

/**
 * The CI of main. The daemon folds `main.ci` over the check runs AND workflow runs of the NEWEST commit only, so a running
 * check shows as `running` (it beats an older green) and a newest commit with no run is `none`, never the green before it.
 */
export function mainCiOf(repo: WatchedRepo): CiState | undefined {
  const main = repo.main;
  if (main === undefined || main.ci === undefined) return undefined;
  if (main.commits.length === 0) return 'none';
  return main.ci;
}

/** Runs on main, newest first: the CI tab lists these first. A run's `event` is kept so a nightly one cannot hide a push. */
export const mainRunsOf = (repo: WatchedRepo): readonly WatchedRun[] =>
  repo.main === undefined ? [] : (repo.runs ?? []).filter(run => run.branch === repo.main?.branch);

/** How long a finished run took, in whole minutes (at least 1), from `startedAt` and `updatedAt`. */
export const runMinutes = (run: Pick<WatchedRun, 'startedAt' | 'updatedAt'>): number =>
  Math.max(1, Math.round((Date.parse(run.updatedAt) - Date.parse(run.startedAt)) / 60_000));

export function repoFacts(repo: WatchedRepo): RepoFacts {
  const mainCi = mainCiOf(repo);
  const bad = [repo.main, repo.release].find(part => part?.problem !== undefined);
  const unread =
    repo.problem !== undefined || repo.runsProblem !== undefined
      ? { since: repo.runsAt ?? repo.checkedAt, code: repo.problem ?? repo.runsProblem ?? '' }
      : bad === undefined
        ? undefined
        : { since: bad.lookedAt, code: bad.problem ?? '' };
  const release = repo.release;
  const code = unread !== undefined || mainCi === undefined ? 'not-read' : mainCi;
  return {
    ...(repo.main === undefined ? {} : { branch: repo.main.branch }),
    mainState: repo.main === undefined ? 'unread' : repo.main.commits.length === 0 ? 'empty' : 'read',
    ...(repo.main?.commits[0] === undefined ? {} : { commit: repo.main.commits[0] }),
    ci: { code, word: code === 'not-read' ? CI_NOT_READ : CI_WORDS[code].card },
    openPulls: repo.pulls.length,
    failingPulls: repo.pulls.filter(pull => pull.ci === 'failing').length,
    releaseState: release === undefined ? 'unread' : release.tag === undefined ? 'empty' : 'read',
    ...(release?.tag === undefined ? {} : { release: { ...release, tag: release.tag } }),
    runsState:
      repo.runsAt === undefined && repo.runs === undefined
        ? 'unread'
        : (repo.runs ?? []).length === 0
          ? 'empty'
          : 'read',
    ...(unread === undefined ? {} : { unread }),
  };
}
