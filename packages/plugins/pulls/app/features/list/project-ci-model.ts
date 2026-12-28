/**
 * WHAT A PROJECT'S PAGE ASKS OF THE PRs (Projects' Runs tab and "needs you" strip): which open PRs have CI, newest first,
 * and which of the owner's own have a red check. Pure over the watch's snapshot, the same one the PRs screen draws.
 */
import {
  type CiState,
  type RepoFacts,
  type RepoRef,
  mayStillSay,
  repoFacts,
  runMinutes,
  runsCutAt,
  type WatchedPull,
  type WatchedRun,
  type WatchProjectView,
} from '../../../contract/index.ts';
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

/** What the strip is told per kind, as Projects' hook names it (by shape, not by import: the name and shape are the agreement). */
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

// ─── the CI tab: main of every repository, then every commit's runs ───────────────────────────────────────────────

/** Worst first: what a commit's row says when its workflows differ. */
const WORST: readonly CiState[] = ['failing', 'running', 'queued', 'cancelled', 'passing', 'none'];
const rank = (ci: CiState): number => WORST.indexOf(ci);

export type CiStateFilter = 'running' | 'failed';

export interface CiScope {
  /** `owner/name` of the one repository the tab is narrowed to. */
  readonly repo?: string;
  readonly branch?: string;
  /** The chips: running (or waiting) commits only, or failed ones only. Absent = all. */
  readonly state?: CiStateFilter;
}

export const readCiScope = (search: string): CiScope => {
  const params = new URLSearchParams(search);
  const repo = params.get('repo');
  const branch = params.get('branch');
  const state = params.get('state');
  return {
    ...(state === 'running' || state === 'failed' ? { state } : {}),
    ...(repo === null || repo === '' ? {} : { repo }),
    ...(branch === null || branch === '' ? {} : { branch }),
  };
};

/** The address after `changes` (a key set to `undefined` is cleared); every other parameter (`?tab=runs`) stays. */
export const withCiScope = (
  pathname: string,
  search: string,
  changes: {
    readonly repo?: string | undefined;
    readonly branch?: string | undefined;
    readonly state?: CiStateFilter | undefined;
  },
): string => {
  const params = new URLSearchParams(search);
  for (const key of ['repo', 'branch', 'state'] as const) {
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
  /** The row of main's newest commit (its workflows), when the held runs include it: a press opens it in place. */
  readonly row?: CiCommitRow;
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
  /** The held open PR whose branch and commit this is, when there is one. */
  readonly pr?: number;
}

export interface CiTab {
  readonly mains: readonly CiMainCard[];
  readonly rows: readonly CiCommitRow[];
  /** What the filters can name. */
  readonly repos: readonly string[];
  readonly branches: readonly string[];
  /** Commits running or waiting, and failed ones, before the chips narrow the list. */
  readonly counts: { readonly running: number; readonly failed: number };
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
    const noCi = facts.mainState === 'read' && facts.runsState === 'empty' && facts.ci.code === 'none';
    const groups = new Map<string, WatchedRun[]>();
    for (const run of runs) {
      const key = `${name}|${run.branch}|${run.headSha ?? `run-${run.id}`}`;
      groups.set(key, [...(groups.get(key) ?? []), run]);
    }
    const mine: CiCommitRow[] = [];
    // The held runs are the newest 30: a commit whose runs reach the edge of a FULL list may have lost workflows, so a green for it is not said.
    const cut = runsCutAt(watched);
    const firstId = runs.reduce((id, each) => Math.min(id, each.id), Number.POSITIVE_INFINITY);
    for (const [key, all] of groups) {
      const tries = newestTry(all);
      const worst = [...tries].sort(
        (a, b) => rank(a.ci) - rank(b.ci) || b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id,
      )[0];
      if (worst === undefined) continue;
      // At the edge of a full list: a run that started at it, the run with the smallest id (a restarted last run starts late),
      // or a commit of main whose own time is before the edge (its push runs may have fallen off while a later PR run is held).
      const knownCommit = watched.main?.commits.find(each => each.sha === worst.headSha);
      const reachesEdge =
        cut !== undefined &&
        (all.some(each => each.startedAt <= cut || each.id === firstId) ||
          (knownCommit !== undefined && !(cut < knownCommit.at)));
      if (reachesEdge && !mayStillSay(worst.ci)) continue;
      const going = tries.some(each => each.ci === 'running' || each.ci === 'queued');
      const updatedAt = tries.reduce((at, each) => (each.updatedAt > at ? each.updatedAt : at), '');
      const commit = watched.main?.commits.find(each => each.sha === worst.headSha);
      const pr = watched.pulls.find(each => each.headRef === worst.branch && each.headSha === worst.headSha);
      mine.push({
        key,
        repo: watched.repo,
        branch: worst.branch,
        ...(worst.headSha === undefined ? {} : { sha: worst.headSha }),
        title: commit?.line ?? worst.title,
        ...(worst.by === undefined ? {} : { by: worst.by }),
        ci: worst.ci,
        updatedAt,
        // The longest SINGLE workflow, never first start to last end: a nightly or a run started again next day is not 1,440 min.
        ...(going ? {} : { minutes: Math.max(...tries.map(each => runMinutes(each))) }),
        open: worst,
        workflows: [...tries].sort((a, b) => rank(a.ci) - rank(b.ci) || a.name.localeCompare(b.name)),
        onMain: worst.branch === watched.main?.branch,
        ...(pr === undefined ? {} : { pr: pr.number }),
      });
    }
    const newest = watched.main?.commits[0];
    const row = newest === undefined ? undefined : mine.find(each => each.sha === newest.sha && each.onMain);
    if (scope.repo !== undefined && scope.repo !== name) continue;
    mains.push({ repo: watched.repo, facts, noCi, ...(row === undefined ? {} : { row }) });
    for (const each of mine) if (scope.branch === undefined || each.branch === scope.branch) rows.push(each);
  }
  const counts = {
    running: rows.filter(each => each.ci === 'running' || each.ci === 'queued').length,
    failed: rows.filter(each => each.ci === 'failing').length,
  };
  const shown =
    scope.state === 'running'
      ? rows.filter(each => each.ci === 'running' || each.ci === 'queued')
      : scope.state === 'failed'
        ? rows.filter(each => each.ci === 'failing')
        : rows;
  shown.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key));
  return {
    mains,
    rows: shown,
    counts,
    repos: view.repos.map(each => repoName(each.repo)),
    branches: [...branches].sort(),
  };
}

// ─── words of the CI tab's rows ───────────────────────────────────────────────────────────────────────────────────

/** "3 min ago", "2 h ago", "4 d ago": when it happened, in the one short form the CI rows use ("just now" under a minute). */
export function ageWords(now: number, instant: string): string {
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return instant;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** Whole minutes a running workflow has been going (at least 1), the longest of those still going in `workflows`. */
export const runningMinutes = (workflows: readonly WatchedRun[], now: number): number =>
  Math.max(
    1,
    ...workflows
      .filter(each => each.ci === 'running')
      .map(each => Math.max(1, Math.round((now - Date.parse(each.startedAt)) / 60_000))),
  );

/** The one word at the right of a row: Fails, Runs 3 min, Waits, Cancelled, or how long a passing one took. */
export function rowWord(ci: CiState, minutes: number | undefined, running: number): string {
  switch (ci) {
    case 'failing':
      return 'Fails';
    case 'running':
      return `Runs ${running} min`;
    case 'queued':
      return 'Waits';
    case 'cancelled':
      return 'Cancelled';
    case 'passing':
      return minutes === undefined ? 'Passes' : `${minutes} min`;
    case 'none':
      return 'No CI';
  }
}
