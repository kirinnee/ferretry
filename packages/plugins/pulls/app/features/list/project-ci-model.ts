/**
 * WHAT A PROJECT'S PAGE ASKS OF THE PRs (Projects' Runs tab and "needs you" strip): which open PRs have CI, newest first,
 * and which of the owner's own have a red check. Pure over the watch's snapshot, the same one the PRs screen draws.
 */
import {
  type CiState,
  type RepoFacts,
  type RepoRef,
  repoFacts,
  runMinutes,
  type WatchedPull,
  type WatchedRun,
  type WatchProjectView,
} from '../../../contract/index.ts';
import { isRed } from './model.ts';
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

/** The owner's own PRs whose CI is failing: the "red checks" the strip counts. */
export const redChecks = (view: WatchProjectView): readonly CiPull[] =>
  pullsWithCi(view).filter(each => isRed(each.pull));
/** What the strip is told per kind, as Projects' hook names it (by shape, not by import: the name and shape are the agreement). */
export interface CheckNeed {
  readonly count: number;
  readonly to: string;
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

// ─── the CI tab: main of every repository, then every commit's runs ───────────────────────────────────────────────

/** Worst first: what a commit's row says when its workflows differ. */
const WORST: readonly CiState[] = ['failing', 'running', 'queued', 'cancelled', 'passing', 'none'];
const rank = (ci: CiState): number => WORST.indexOf(ci);

export interface CiScope {
  /** `owner/name` of the one repository the tab is narrowed to. */
  readonly repo?: string;
  readonly branch?: string;
}

export const readCiScope = (search: string): CiScope => {
  const params = new URLSearchParams(search);
  const repo = params.get('repo');
  const branch = params.get('branch');
  return { ...(repo === null || repo === '' ? {} : { repo }), ...(branch === null || branch === '' ? {} : { branch }) };
};

/** The address after `changes` (a key set to `undefined` is cleared); every other parameter (`?tab=runs`) stays. */
export const withCiScope = (
  pathname: string,
  search: string,
  changes: { readonly repo?: string | undefined; readonly branch?: string | undefined },
): string => {
  const params = new URLSearchParams(search);
  for (const key of ['repo', 'branch'] as const) {
    if (!(key in changes)) continue;
    const value = changes[key];
    if (value === undefined) params.delete(key);
    else params.set(key, value);
  }
  const text = params.toString();
  return text === '' ? pathname : `${pathname}?${text}`;
};

export const repoName = (repo: Pick<RepoRef, 'owner' | 'name'>): string => `${repo.owner}/${repo.name}`;

export interface CiMainCard {
  readonly repo: RepoRef;
  readonly facts: RepoFacts;
  /** The repository has no CI at all: Actions off or never used, and main's newest commit has no run. */
  readonly noCi: boolean;
}

/** ONE commit on ONE branch: its workflows (each one's newest try) as a single row with the worst state. */
export interface CiCommitRow {
  readonly key: string;
  readonly repo: RepoRef;
  readonly branch: string;
  readonly sha?: string;
  readonly title: string;
  readonly by?: string;
  readonly ci: CiState;
  readonly updatedAt: string;
  /** Whole minutes, only once nothing in the commit is still going. */
  readonly minutes?: number;
  /** The run a press opens: the worst of the commit, the newest of those. */
  readonly open: WatchedRun;
  readonly workflows: readonly WatchedRun[];
  readonly onMain: boolean;
}

export interface CiTab {
  readonly mains: readonly CiMainCard[];
  readonly rows: readonly CiCommitRow[];
  /** What the filters can name. */
  readonly repos: readonly string[];
  readonly branches: readonly string[];
}

const newestTry = (runs: readonly WatchedRun[]): WatchedRun[] => {
  const latest = new Map<string, WatchedRun>();
  for (const run of runs) {
    const key = `${run.name}|${run.event}`;
    const had = latest.get(key);
    if (had === undefined || run.startedAt > had.startedAt || (run.startedAt === had.startedAt && run.id > had.id))
      latest.set(key, run);
  }
  return [...latest.values()];
};

/** The CI tab of a project, pure over the watch: main of every repository on top, then every commit's runs, newest first. */
export function ciTab(view: WatchProjectView, scope: CiScope = {}): CiTab {
  const mains: CiMainCard[] = [];
  const rows: CiCommitRow[] = [];
  const branches = new Set<string>();
  for (const watched of view.repos) {
    const name = repoName(watched.repo);
    const facts = repoFacts(watched);
    const runs = watched.runs ?? [];
    for (const run of runs) if (run.branch !== '') branches.add(run.branch);
    if (scope.repo !== undefined && scope.repo !== name) continue;
    const noCi = facts.mainState === 'read' && facts.runsState === 'empty' && facts.ci.code === 'none';
    mains.push({ repo: watched.repo, facts, noCi });
    const groups = new Map<string, WatchedRun[]>();
    for (const run of runs) {
      if (scope.branch !== undefined && run.branch !== scope.branch) continue;
      const key = `${name}|${run.branch}|${run.headSha ?? `run-${run.id}`}`;
      groups.set(key, [...(groups.get(key) ?? []), run]);
    }
    for (const [key, all] of groups) {
      const tries = newestTry(all);
      const worst = [...tries].sort(
        (a, b) => rank(a.ci) - rank(b.ci) || b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id,
      )[0];
      if (worst === undefined) continue;
      const ci = worst.ci;
      const going = tries.some(each => each.ci === 'running' || each.ci === 'queued');
      const updatedAt = tries.reduce((at, each) => (each.updatedAt > at ? each.updatedAt : at), '');
      const startedAt = tries.reduce((at, each) => (each.startedAt < at ? each.startedAt : at), worst.startedAt);
      const commit = watched.main?.commits.find(each => each.sha === worst.headSha);
      rows.push({
        key,
        repo: watched.repo,
        branch: worst.branch,
        ...(worst.headSha === undefined ? {} : { sha: worst.headSha }),
        title: commit?.line ?? worst.title,
        ...(worst.by === undefined ? {} : { by: worst.by }),
        ci,
        updatedAt,
        ...(going ? {} : { minutes: runMinutes({ startedAt, updatedAt }) }),
        open: worst,
        workflows: tries,
        onMain: worst.branch === watched.main?.branch,
      });
    }
  }
  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key));
  return {
    mains,
    rows,
    repos: view.repos.map(each => repoName(each.repo)),
    branches: [...branches].sort(),
  };
}
