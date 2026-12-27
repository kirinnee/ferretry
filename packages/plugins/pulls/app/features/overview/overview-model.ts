/**
 * THE OVERVIEW'S PARTS AS DATA (no React, no calls): which repositories, PRs and latest things a project's Overview and the panel
 * beside a chat draw, in what order, and how many. Every fact and word of a repository is `repoFacts`' (one fold, one set of words);
 * this file only orders and cuts. Nothing here asks GitHub anything: it reads what the watch holds.
 */
import type { WatchedPull, WatchedRepo, WatchProjectView } from '../../../contract/index.ts';
import { type RepoFacts, repoFacts } from '../../../contract/repo-facts.ts';

export type OverviewLayout = 'wide' | 'narrow';

export interface RepoCardModel {
  readonly repo: WatchedRepo;
  readonly facts: RepoFacts;
}

/** Repositories: failing CI of main first, then running, then the newest commit on main first. */
export const orderedRepos = (repos: readonly WatchedRepo[]): readonly RepoCardModel[] => {
  const rank = (facts: RepoFacts): number => (facts.ci.code === 'failing' ? 0 : facts.ci.code === 'running' ? 1 : 2);
  const at = (facts: RepoFacts): number => Date.parse(facts.commit?.at ?? '') || 0;
  return repos
    .map(repo => ({ repo, facts: repoFacts(repo) }))
    .toSorted((left, right) => rank(left.facts) - rank(right.facts) || at(right.facts) - at(left.facts));
};

/** How the repositories part draws: up to 3 as cards; more than 3 the first 6 cards wide or the first 5 rows on a phone. */
export interface RepoShape {
  readonly form: 'none' | 'one' | 'cards' | 'rows';
  readonly shown: number;
  /** The rest, behind "All N". */
  readonly hidden: number;
}

export const WIDE_REPOS = 6;
export const PHONE_ROWS = 5;

export const repoShape = (count: number, layout: OverviewLayout, expanded: boolean): RepoShape => {
  if (count === 0) return { form: 'none', shown: 0, hidden: 0 };
  if (count === 1) return { form: 'one', shown: 1, hidden: 0 };
  if (count <= 3) return { form: 'cards', shown: count, hidden: 0 };
  const form = layout === 'wide' ? 'cards' : 'rows';
  const limit = expanded ? count : layout === 'wide' ? WIDE_REPOS : PHONE_ROWS;
  const shown = Math.min(count, limit);
  return { form, shown, hidden: count - shown };
};

export interface OverviewPull {
  readonly repo: WatchedRepo['repo'];
  readonly pull: WatchedPull;
}

/** Open PRs of all repositories, newest movement first. */
export const openPullsOf = (view: Pick<WatchProjectView, 'repos'>): readonly OverviewPull[] =>
  view.repos
    .flatMap(repo => repo.pulls.map(pull => ({ repo: repo.repo, pull })))
    .toSorted((left, right) => (Date.parse(right.pull.updatedAt) || 0) - (Date.parse(left.pull.updatedAt) || 0));

export const WIDE_PULLS = 8;
export const NARROW_PULLS = 5;
export const pullsShown = (layout: OverviewLayout): number => (layout === 'wide' ? WIDE_PULLS : NARROW_PULLS);

/** The one word at the end of a PR row, the first that is true in this order: needs your Yes, CI fails, draft, N comments. */
export const pullWord = (pull: WatchedPull): string | undefined =>
  pull.requestedMe
    ? 'needs your Yes'
    : pull.ci === 'failing'
      ? 'CI fails'
      : pull.draft
        ? 'draft'
        : pull.comments > 0
          ? pull.comments === 1
            ? '1 comment'
            : `${pull.comments} comments`
          : undefined;

export interface LatestItem {
  readonly kind: 'commit' | 'release';
  readonly repo: WatchedRepo['repo'];
  /** The commit's first line, or the release's tag. */
  readonly text: string;
  readonly by?: string;
  readonly at: string;
  readonly url?: string;
}

export const LATEST_SHOWN = 4;

/** Commits on main and releases of all repositories, blended, newest first. Only what the watch holds. */
export const latestOf = (repos: readonly WatchedRepo[]): readonly LatestItem[] =>
  repos
    .flatMap((repo): readonly LatestItem[] => {
      const facts = repoFacts(repo);
      const commits = (repo.main?.commits ?? []).map(
        (commit): LatestItem => ({
          kind: 'commit',
          repo: repo.repo,
          text: commit.line,
          at: commit.at,
          ...(commit.by === undefined ? {} : { by: commit.by }),
          ...(commit.url === undefined ? {} : { url: commit.url }),
        }),
      );
      const release =
        facts.release?.at === undefined
          ? []
          : [
              {
                kind: 'release' as const,
                repo: repo.repo,
                text: facts.release.tag,
                at: facts.release.at,
                ...(facts.release.url === undefined ? {} : { url: facts.release.url }),
              },
            ];
      return [...commits, ...release];
    })
    .toSorted((left, right) => (Date.parse(right.at) || 0) - (Date.parse(left.at) || 0))
    .slice(0, LATEST_SHOWN);

/**
 * How many open PRs the watch holds of ONE repository at most (the newest 30). A repository at this number may have more on GitHub, so
 * a total that includes it is a floor ("30+"), never an exact-looking sum. This stands in until `repoFacts` carries its own yes/no for
 * "there is more": then this rule is replaced by that one fact, and nothing else here changes.
 */
export const WATCH_PULL_CAP = 30;

/** The open PRs of all repositories, from `repoFacts` alone; `more` = the number is a floor. */
export const openTotal = (repos: readonly WatchedRepo[]): { readonly count: number; readonly more: boolean } => {
  const facts = repos.map(repoFacts);
  return {
    count: facts.reduce((sum, each) => sum + each.openPulls, 0),
    more: facts.some(each => each.openPulls >= WATCH_PULL_CAP),
  };
};

export const totalWord = (total: { readonly count: number; readonly more: boolean }): string =>
  total.more ? `${total.count}+` : String(total.count);
