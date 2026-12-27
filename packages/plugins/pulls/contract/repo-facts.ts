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

export interface RepoFacts {
  /** The default branch, when it was read. */
  readonly branch?: string;
  /** Main's newest commit, when there is one. */
  readonly commit?: WatchedCommit;
  /** CI of main: absent = not read. `running` beats an older green; a newest commit with no run is `none`. */
  readonly mainCi?: CiState;
  /** The card's word for main's CI ("CI passes", "No CI", "CI not read"). */
  readonly mainCiWord: string;
  readonly openPulls: number;
  /** Open PRs whose CI fails. */
  readonly failingPulls: number;
  /** `undefined` = never read; `null` = read, and there is none. */
  readonly release: WatchedRelease | null | undefined;
  /** Set when the latest look at any part did not answer: the old numbers stay, and this says since when they are good. */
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
  const lookedAt = [repo.main, repo.release].flatMap(part => (part?.problem === undefined ? [] : [part]));
  const failed =
    repo.problem !== undefined || repo.runsProblem !== undefined
      ? { since: repo.runsAt ?? repo.checkedAt, code: repo.problem ?? repo.runsProblem ?? '' }
      : lookedAt[0] === undefined
        ? undefined
        : { since: lookedAt[0].lookedAt, code: lookedAt[0].problem ?? '' };
  const release = repo.release;
  return {
    ...(repo.main === undefined ? {} : { branch: repo.main.branch }),
    ...(repo.main?.commits[0] === undefined ? {} : { commit: repo.main.commits[0] }),
    ...(mainCi === undefined ? {} : { mainCi }),
    mainCiWord: failed !== undefined || mainCi === undefined ? CI_NOT_READ : CI_WORDS[mainCi].card,
    openPulls: repo.pulls.length,
    failingPulls: repo.pulls.filter(pull => pull.ci === 'failing').length,
    release: release === undefined ? undefined : release.tag === undefined ? null : release,
    ...(failed === undefined ? {} : { unread: failed }),
  };
}
