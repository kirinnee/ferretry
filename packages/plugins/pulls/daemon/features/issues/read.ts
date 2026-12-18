import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import {
  MAX_ISSUE_COMMENTS,
  MAX_ISSUES_PER_REPO,
  PULLS_CODES,
  type IssueDetail,
  type IssuePageAnswer,
  type IssueRepoEntry,
  type PullsCode,
  type RepoRef,
} from '../../../contract/index.ts';
import type { GithubClient, ReadFailure } from '../../adapters/github/client.ts';
import { mapComments } from '../detail/map.ts';
import { err, ok, type Result } from '@ferretry/std';
import { issueUrl, mapDetail, mapSummary } from './map.ts';

type Reader = Pick<GithubClient, 'get' | 'getAll'>;

/** Repositories read at once: one account has one connection, not a firehose. */
const AT_ONCE = 4;
/** GitHub's list holds pull requests too, so two pages of 100 are read to fill one list of issues. */
const LIST_PAGES = 2;
const COMMENT_PAGES = MAX_ISSUE_COMMENTS / 100;

/** The issue address on GitHub's side of a repository. */
const base = (repo: Pick<RepoRef, 'owner' | 'name'>): string => `/repos/${repo.owner}/${repo.name}`;

export interface IssueScope {
  readonly project: string;
  readonly account: GitAccountId;
  readonly repo: RepoRef;
}

/** Issue address → card id, for the project's board (empty when there is no Board). */
export type CardIndex = ReadonlyMap<string, string>;

const failed = (repo: RepoRef, code: PullsCode): IssueRepoEntry => ({ state: 'unread', repo, code });

/**
 * One repository's open issues, newest-updated first. Every read goes through the one client, so it is conditional (an
 * unchanged answer is a free `304`) and stops while the rate budget is paused. Pull requests, which GitHub's issue list
 * also holds, are left out.
 */
async function readRepo(
  github: Reader,
  scope: IssueScope,
  cards: CardIndex,
  nowMs: () => number,
): Promise<IssueRepoEntry> {
  const { project, account, repo } = scope;
  const read = await github.getAll(
    { project, account, path: `${base(repo)}/issues?state=open&sort=updated&direction=desc&per_page=100` },
    LIST_PAGES,
  );
  if (!read.ok) return failed(repo, read.error.code);
  const issues = read.value.items.flatMap(item => mapSummary(item, repo, cards) ?? []);
  return {
    state: 'read',
    repo,
    issues: issues.slice(0, MAX_ISSUES_PER_REPO),
    more: issues.length > MAX_ISSUES_PER_REPO || read.value.truncated,
    checkedAt: new Date(nowMs()).toISOString(),
  };
}

/**
 * The open issues of each repository, in the order given. Repositories are read a few at a time; once a read says the
 * account is paused no further one is asked and the rest answer `unread` with that reason. Never throws.
 */
export async function readIssues(
  github: Reader,
  scopes: readonly IssueScope[],
  cards: CardIndex,
  nowMs: () => number,
): Promise<readonly IssueRepoEntry[]> {
  const entries: IssueRepoEntry[] = [];
  let paused = false;
  for (let at = 0; at < scopes.length; at += AT_ONCE) {
    const batch = await Promise.all(
      scopes
        .slice(at, at + AT_ONCE)
        .map(async scope =>
          paused
            ? failed(scope.repo, PULLS_CODES.paused)
            : await readRepo(github, scope, cards, nowMs).catch(() => failed(scope.repo, PULLS_CODES.github)),
        ),
    );
    for (const entry of batch) if (entry.state === 'unread' && entry.code === PULLS_CODES.paused) paused = true;
    entries.push(...batch);
  }
  return entries;
}

/** A pause is an answer ("until when"), not a failure. */
function paused(failure: ReadFailure): Result<IssuePageAnswer, ReadFailure> {
  if (failure.code === PULLS_CODES.paused && failure.pausedUntilMs !== undefined)
    return ok({ kind: 'paused', until: new Date(failure.pausedUntilMs).toISOString() });
  return err(failure);
}

/** One issue (no comments). A pull request answers `not found`: these pages are for issues. */
export async function readIssue(
  github: Pick<GithubClient, 'get'>,
  scope: IssueScope & { readonly number: number },
  cards: CardIndex,
): Promise<Result<IssueDetail, ReadFailure>> {
  const { project, account, repo, number } = scope;
  const issue = await github.get({ project, account, path: `${base(repo)}/issues/${String(number)}` });
  if (!issue.ok) return issue;
  const detail = mapDetail(issue.value.body, repo, cards);
  return detail === undefined
    ? err({ code: PULLS_CODES.notFound, message: 'GitHub has no issue with that number' })
    : ok(detail);
}

/** One issue and its comments. */
export async function readIssuePage(
  github: Reader,
  scope: IssueScope & { readonly number: number },
  cards: CardIndex,
): Promise<Result<IssuePageAnswer, ReadFailure>> {
  const { project, account, repo, number } = scope;
  const issue = await readIssue(github, scope, cards);
  if (!issue.ok) return paused(issue.error);
  const comments = await github.getAll(
    { project, account, path: `${base(repo)}/issues/${String(number)}/comments?per_page=100` },
    COMMENT_PAGES,
  );
  if (!comments.ok) return paused(comments.error);
  return ok({
    kind: 'page',
    issue: issue.value,
    comments: mapComments(comments.value.items, issueUrl(repo, number)).slice(0, MAX_ISSUE_COMMENTS),
    truncated: comments.value.truncated,
  });
}
