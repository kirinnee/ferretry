/**
 * WHAT A PROJECT'S PAGE ASKS OF THE PRs (Projects' Runs tab and "needs you" strip): which open PRs have CI, newest first,
 * and which of the owner's own have a red check. Pure over the watch's snapshot, the same one the PRs screen draws.
 */
import type { RepoRef, WatchedPull, WatchProjectView } from '../../../contract/index.ts';
import type { Reading } from './overview-store.ts';

export interface CiPull {
  readonly repo: RepoRef;
  readonly pull: WatchedPull;
}

const newest = (a: CiPull, b: CiPull): number =>
  b.pull.updatedAt.localeCompare(a.pull.updatedAt) || b.pull.number - a.pull.number;

/** Every open PR of the project that has CI (a run is queued, running, finished or cancelled), newest update first. */
export const pullsWithCi = (view: WatchProjectView): readonly CiPull[] =>
  view.repos
    .flatMap(repo => repo.pulls.map(pull => ({ repo: repo.repo, pull })))
    .filter(each => each.pull.ci !== 'none')
    .sort(newest);

/** The owner's own PRs whose CI is failing: the "red checks" the strip counts. */ /** What the strip is told per kind, as Projects' hook names it (by shape, not by import: the name and shape are the agreement). */
export interface CheckNeed {
  readonly count: number;
  readonly to: string;
  /** Each thing by its name (the strip draws a row for each). */
  readonly items?: readonly { readonly id: string; readonly words: string; readonly to: string }[];
  /** The count is a floor (the watch holds only the newest PRs of a repository). */
  readonly more?: boolean;
}
export type ChecksReading =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly need: CheckNeed }
  | { readonly state: 'failed'; readonly last?: CheckNeed }
  | { readonly state: 'hidden' };

/**
 * Which of the four the strip's red-checks source is, from the kept reading: still loading; ready (a zero is an answer);
 * failed (a first read that failed has no last count; a refresh that failed after a good read keeps it); or hidden (the
 * daemon refused this device the read, so there is nothing to say and nothing wrong). `need` is what the reading holds.
 */
export const checksReading = (reading: Reading, need: CheckNeed): ChecksReading => {
  if (reading.status === 'loading') return { state: 'loading' };
  if (reading.status === 'failed') return reading.refused === true ? { state: 'hidden' } : { state: 'failed' };
  return reading.stale === undefined ? { state: 'ready', need } : { state: 'failed', last: need };
};
