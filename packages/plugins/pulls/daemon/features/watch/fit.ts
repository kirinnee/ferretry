import type { WatchedPull, WatchedRepo, WatchSnapshot } from '../../../contract/index.ts';

/**
 * What a project's watch snapshot may weigh when it is written: under the state's own 8 MiB bound, with room for the
 * repositories it could not cut. A real watch of 500 repositories is a few MB; this is the bound for a pathological one.
 */
export const SNAPSHOT_BUDGET_BYTES = 6 * 1024 * 1024;

/** How many newest PRs each repository keeps, tried in order until the snapshot fits; the last step also lets go of the run lists. */
const STEPS: readonly { readonly pulls: number; readonly runs: boolean }[] = [
  { pulls: 30, runs: true },
  { pulls: 10, runs: true },
  { pulls: 5, runs: true },
  { pulls: 0, runs: true },
  { pulls: 0, runs: false },
];

const bytesOf = (snapshot: WatchSnapshot): number => Buffer.byteLength(JSON.stringify(snapshot));

const newestFirst = (a: WatchedPull, b: WatchedPull): number => b.updatedAt.localeCompare(a.updatedAt);

const trimmed = (repo: WatchedRepo, pulls: number, runs: boolean): WatchedRepo => {
  const { runs: heldRuns, ...rest } = repo;
  const cut = repo.pulls.length > pulls;
  return {
    ...rest,
    pulls: cut ? [...repo.pulls].sort(newestFirst).slice(0, pulls) : repo.pulls,
    // A repository that lost PRs here says so with a mark of its own (GitHub's own page limit, `morePulls`, is not this).
    ...(cut || repo.morePulls === true ? { morePulls: true } : {}),
    ...(cut || repo.bytesCut === true ? { bytesCut: true } : {}),
    ...(runs && heldRuns !== undefined ? { runs: heldRuns } : {}),
  };
};

/**
 * The snapshot as it is written: whole when it fits, else every repository keeps fewer of its newest PRs (and says it holds
 * more) until it fits. A pure cut by bytes, never an error: a snapshot the store would refuse would stop the watch for the
 * whole project. Order and every other fact stay.
 */
export function fitSnapshot(snapshot: WatchSnapshot, budget = SNAPSHOT_BUDGET_BYTES): WatchSnapshot {
  if (bytesOf(snapshot) <= budget) return snapshot;
  let last = snapshot;
  for (const step of STEPS) {
    last = { repos: snapshot.repos.map(repo => trimmed(repo, step.pulls, step.runs)) };
    if (bytesOf(last) <= budget) return last;
  }
  return last;
}

/**
 * The PRs of a fresh look that may be told about against `earlier`. A repository cut by bytes here (it says `bytesCut`) has no
 * record of the others, so one of them showing up again is not "new": it counts only when it was opened after that look. Every
 * other repository tells every PR, as it always did (GitHub's own page limit is not this).
 */
export function tellablePulls(earlier: WatchedRepo, fresh: readonly WatchedPull[]): readonly WatchedPull[] {
  if (earlier.bytesCut !== true) return fresh;
  const known = new Set(earlier.pulls.map(pull => pull.number));
  return fresh.filter(pull => known.has(pull.number) || pull.createdAt > earlier.checkedAt);
}
