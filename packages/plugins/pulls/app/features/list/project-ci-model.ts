/**
 * WHAT A PROJECT'S PAGE ASKS OF THE PRs ("needs you" strip): which of the owner's own open PRs have a red check. Pure
 * over the watch's snapshot, the same one the PRs screen draws.
 */
import type { RepoRef, WatchedPull, WatchProjectView } from '../../../contract/index.ts';

export interface CiPull {
  readonly repo: RepoRef;
  readonly pull: WatchedPull;
}

const newest = (a: CiPull, b: CiPull): number =>
  b.pull.updatedAt.localeCompare(a.pull.updatedAt) || b.pull.number - a.pull.number;

/** The owner's own PRs whose CI is failing: the "red checks" the strip counts, newest update first. */
export const redChecks = (view: WatchProjectView): readonly CiPull[] =>
  view.repos
    .flatMap(repo => repo.pulls.map(pull => ({ repo: repo.repo, pull })))
    .filter(each => each.pull.mine && each.pull.ci === 'failing')
    .sort(newest);
