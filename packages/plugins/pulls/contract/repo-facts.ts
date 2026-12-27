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

/** Worst first: the one state of several workflows (or several runs of a commit). */
const WORST: readonly CiState[] = ['failing', 'running', 'queued', 'cancelled', 'passing', 'none'];
export const worstCi = (states: readonly CiState[]): CiState =>
  [...states].sort((a, b) => WORST.indexOf(a) - WORST.indexOf(b))[0] ?? 'none';

/** A part's "not read since": the last GOOD look, and a code of ours for why the latest one did not answer. */
export interface Unread {
  readonly since: string;
  readonly code: string;
}

export interface RepoFacts {
  /** The default branch, when it was read. */
  readonly branch?: string;
  /** Main: `empty` = looked, no commit (word: "No commits yet"); `unread` = never read (say nothing). */
  readonly mainState: PartState;
  /** Main's newest commit, when there is one. */
  readonly commit?: WatchedCommit;
  /**
   * CI of main as a code and its card word; one set of words for every surface. `not-read` only when main's CI was never
   * read (or the newest commit's page did not answer): never for a failed read of something else. When the newest commit
   * has no run (a release or `[skip ci]` commit) and an older one of the five held does, `commitsAgo` says how many commits
   * back the word is from, and the word says it too.
   */
  readonly ci: {
    readonly code: CiState | 'not-read';
    readonly word: string;
    readonly commitsAgo?: number;
    /** The commit the word is ABOUT (main's newest, or the older one `commitsAgo` names): show this sha beside the word, never the newest's. */
    readonly sha?: string;
  };
  /** Open PRs held (at most the newest 30 a look reads). */
  readonly openPulls: number;
  /** True when the repository has more open PRs than are held: draw "30+", and "of the newest 30" for the failing count. */
  readonly openPullsMore: boolean;
  /** The count as words: "7", or "30+". */
  readonly openPullsWord: string;
  /** Open PRs (of those held) whose CI fails. */
  readonly failingPulls: number;
  /** `empty` = looked, none (word: "No release"); `unread` = never read (say nothing). */
  readonly releaseState: PartState;
  readonly release?: Required<Pick<WatchedRelease, 'tag'>> & WatchedRelease;
  /** Runs: `empty` = looked, none (Actions off or never used). */
  readonly runsState: PartState;
  /** Main (or the whole repository) did not answer last time: "Not read since <since>" in place of the CI word; old facts stay. */
  readonly unread?: Unread;
  /** The newest release did not answer last time; says so beside the release only, never on the CI word. */
  readonly releaseUnread?: Unread;
  /** The latest runs did not answer last time; says so beside the runs only. */
  readonly runsUnread?: Unread;
}

/**
 * WHERE THE HELD RUNS END. The runs are the newest 30 of ANY branch; when GitHub sent a full page the oldest commit in it may
 * have lost some workflows over the edge, so a "passing" for it can be green from a cut list. This returns the start of the oldest
 * run held when the list is cut (a full page), else `undefined` (the list is whole). BOTH places that say a word from the runs
 * ask this: the older-commit word below (whole for a commit when its time is after the edge) and the CI tab (a commit group is
 * whole when all its runs started after the edge). Failing, running and waiting may still be said of a cut commit; passing may not.
 */
export function runsCutAt(repo: Pick<WatchedRepo, 'runs' | 'runsFull'>): string | undefined {
  if (repo.runsFull !== true) return undefined;
  return (repo.runs ?? []).reduce<string | undefined>(
    (oldest, run) => (oldest === undefined || run.startedAt < oldest ? run.startedAt : oldest),
    undefined,
  );
}

/** What a cut list may still say of a commit: a bad or going state is true however many workflows were lost; a green is not. */
export const mayStillSay = (ci: CiState): boolean => ci === 'failing' || ci === 'running' || ci === 'queued';

/** The CI word of main: the newest commit's; with none, the nearest older commit of the five that has a held run. */
function mainCiOf(
  repo: WatchedRepo,
): { readonly code: CiState; readonly commitsAgo?: number; readonly sha?: string } | undefined {
  const main = repo.main;
  if (main === undefined || main.ci === undefined) return undefined;
  if (main.commits.length === 0) return { code: 'none' };
  const newest = main.commits[0]?.sha;
  if (main.ci !== 'none') return { code: main.ci, ...(newest === undefined ? {} : { sha: newest }) };
  const cut = runsCutAt(repo);
  for (const [ago, commit] of main.commits.entries()) {
    if (ago === 0) continue;
    const runs = (repo.runs ?? []).filter(run => run.headSha === commit.sha);
    // Whole for this commit: the list is not cut, or the oldest run held started before the commit itself.
    const whole = cut === undefined || cut < commit.at;
    if (runs.length > 0) {
      const code = worstCi(runs.map(run => run.ci));
      if (whole || mayStillSay(code)) return { code, commitsAgo: ago, sha: commit.sha };
      return undefined;
    }
    // No run held for it and the list is cut here: it may have lost them all; nothing can be said (never "none", never green).
    if (!whole) return undefined;
  }
  return { code: 'none', ...(newest === undefined ? {} : { sha: newest }) };
}

/** How long a finished run took, in whole minutes (at least 1), from `startedAt` and `updatedAt`. */
export const runMinutes = (run: Pick<WatchedRun, 'startedAt' | 'updatedAt'>): number =>
  Math.max(1, Math.round((Date.parse(run.updatedAt) - Date.parse(run.startedAt)) / 60_000));

export function repoFacts(repo: WatchedRepo): RepoFacts {
  const found = mainCiOf(repo);
  const unread: Unread | undefined =
    repo.problem !== undefined
      ? { since: repo.checkedAt, code: repo.problem }
      : repo.main?.problem !== undefined
        ? { since: repo.main.lookedAt, code: repo.main.problem }
        : undefined;
  const release = repo.release;
  const code = found?.code ?? 'not-read';
  const agoWord =
    found?.commitsAgo === undefined ? '' : `, ${found.commitsAgo} commit${found.commitsAgo === 1 ? '' : 's'} ago`;
  const more = repo.morePulls === true;
  return {
    ...(repo.main === undefined ? {} : { branch: repo.main.branch }),
    mainState: repo.main === undefined ? 'unread' : repo.main.commits.length === 0 ? 'empty' : 'read',
    ...(repo.main?.commits[0] === undefined ? {} : { commit: repo.main.commits[0] }),
    ci: {
      code,
      word: code === 'not-read' ? CI_NOT_READ : `${CI_WORDS[code].card}${agoWord}`,
      ...(found?.commitsAgo === undefined ? {} : { commitsAgo: found.commitsAgo }),
      ...(found?.sha === undefined ? {} : { sha: found.sha }),
    },
    openPulls: repo.pulls.length,
    openPullsMore: more,
    openPullsWord: more ? `${repo.pulls.length}+` : String(repo.pulls.length),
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
    ...(release?.problem === undefined ? {} : { releaseUnread: { since: release.lookedAt, code: release.problem } }),
    ...(repo.runsProblem === undefined
      ? {}
      : { runsUnread: { since: repo.runsAt ?? repo.checkedAt, code: repo.runsProblem } }),
  };
}
