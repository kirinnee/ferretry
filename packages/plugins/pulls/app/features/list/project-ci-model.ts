/**
 * WHAT A PROJECT'S PAGE ASKS OF THE PRs (Projects' Runs tab and "needs you" strip): which open PRs have CI, newest first,
 * and which of the owner's own have a red check. Pure over the watch's snapshot, the same one the PRs screen draws.
 */
import type { RepoRef, WatchedPull, WatchProjectView } from '../../../contract/index.ts';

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

/** The owner's own PRs whose CI is failing: the "red checks" the strip counts. */
export const redChecks = (view: WatchProjectView): readonly CiPull[] =>
  pullsWithCi(view).filter(each => each.pull.mine && each.pull.ci === 'failing');
