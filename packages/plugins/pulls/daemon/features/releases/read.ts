import { z } from 'zod';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import {
  MAX_COMPARE_COMMITS,
  MAX_READY_PULLS,
  PULLS_CODES,
  type PullsCode,
  type ReadyPull,
  type ReleaseEntry,
  type RepoRef,
} from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';

type Reader = Pick<GithubClient, 'get'>;

/** Repositories read at once: one account has one connection, not a firehose. */
const AT_ONCE = 4;
/** The longest PR title kept (a longer one ends in an ellipsis). */
const MAX_TITLE = 300;

export interface ReleaseScope {
  readonly project: string;
  readonly account: GitAccountId;
  readonly repo: RepoRef;
}

/** Only what is read of each answer: a field of another purpose missing or new must not drop the entry. */
const RepoFactsSchema = z.object({ default_branch: z.string().min(1).max(255) });
const ReleaseFactsSchema = z.object({
  tag_name: z.string().min(1).max(255),
  name: z.string().nullable().optional(),
  published_at: z.iso.datetime().nullable().optional(),
  created_at: z.iso.datetime().optional(),
  html_url: z.url().max(500),
});
const CompareFactsSchema = z.object({
  ahead_by: z.number().int().nonnegative(),
  commits: z.array(z.object({ commit: z.object({ message: z.string() }) })),
});

/**
 * A ref as one path segment. Its dots are written `%2E`: the account seam refuses any path holding two dots in a row (a way
 * to climb out of the path), and a compare is `tag...branch`. GitHub reads the encoded dots as the dots they are.
 */
const segment = (ref: string): string => encodeURIComponent(ref).replaceAll('.', '%2E');

const pathOf = (scope: ReleaseScope, rest: string): string => `/repos/${scope.repo.owner}/${scope.repo.name}${rest}`;

/** A title kept whole when it fits, else cut at the bound with an ellipsis. */
const clip = (text: string): string => (text.length <= MAX_TITLE ? text : `${text.slice(0, MAX_TITLE - 1)}…`);

/**
 * The merged PR a commit message names, if it names one: a squash merge ends its first line with `(#123)`; a merge commit
 * starts `Merge pull request #123 from …` and carries the PR's title as the first line of its body. Anything else (a direct
 * push) names no PR and only counts as a commit.
 */
export function pullOfMessage(message: string): ReadyPull | undefined {
  const lines = message.split('\n');
  const first = (lines[0] ?? '').trim();
  const squash = /^(.*\S)\s+\(#([1-9][0-9]{0,9})\)$/u.exec(first);
  if (squash !== null) return { number: Number(squash[2]), title: clip(squash[1] as string) };
  const merge = /^Merge pull request #([1-9][0-9]{0,9}) from \S+/u.exec(first);
  if (merge === null) return undefined;
  const title = lines
    .slice(1)
    .map(line => line.trim())
    .find(line => line.length > 0);
  return { number: Number(merge[1]), title: clip(title ?? `Pull request #${merge[1]}`) };
}

/** The PRs of a page of commits (oldest first, as GitHub lists a compare), newest first and each number once. */
export function pullsOfCommits(messages: readonly string[]): readonly ReadyPull[] {
  const seen = new Set<number>();
  const found: ReadyPull[] = [];
  for (const message of [...messages].reverse()) {
    const pull = pullOfMessage(message);
    if (pull === undefined || seen.has(pull.number)) continue;
    seen.add(pull.number);
    found.push(pull);
  }
  return found;
}

/** How a read that did not answer is told: the code, and whether it ends the batch (a pause is for the account, not one repository). */
const failed = (repo: RepoRef, code: PullsCode): ReleaseEntry => ({ state: 'unread', repo, code });

/**
 * One repository: its default branch and its latest release (both read at once), then, when there is a release, the
 * commits since its tag. Every read goes through the one client, so it is conditional (an unchanged answer is a free `304`)
 * and stops while the rate budget is paused. A repository with no release answers "read" with no `latest`.
 */
async function readRepo(github: Reader, scope: ReleaseScope, nowMs: () => number): Promise<ReleaseEntry> {
  const { project, account, repo } = scope;
  const [facts, release] = await Promise.all([
    github.get({ project, account, path: pathOf(scope, '') }),
    github.get({ project, account, path: pathOf(scope, '/releases/latest') }),
  ]);
  if (!facts.ok) return failed(repo, facts.error.code);
  const branch = RepoFactsSchema.safeParse(facts.value.body);
  if (!branch.success) return failed(repo, PULLS_CODES.github);
  if (!release.ok) {
    // GitHub answers 404 for "this repository has no release": that is an answer, not a miss.
    if (release.error.code !== PULLS_CODES.notFound) return failed(repo, release.error.code);
    return { state: 'read', repo, checkedAt: new Date(nowMs()).toISOString() };
  }
  const parsed = ReleaseFactsSchema.safeParse(release.value.body);
  if (!parsed.success) return failed(repo, PULLS_CODES.github);
  const publishedAt = parsed.data.published_at ?? parsed.data.created_at;
  if (publishedAt === undefined) return failed(repo, PULLS_CODES.github);
  const latest = {
    tag: parsed.data.tag_name,
    ...(parsed.data.name ? { name: parsed.data.name.slice(0, 255) } : {}),
    publishedAt,
    url: parsed.data.html_url,
  };
  const range = `${segment(latest.tag)}%2E%2E%2E${segment(branch.data.default_branch)}`;
  const compare = await github.get({
    project,
    account,
    path: pathOf(scope, `/compare/${range}?per_page=${MAX_COMPARE_COMMITS}`),
  });
  const checkedAt = new Date(nowMs()).toISOString();
  if (!compare.ok) return { state: 'read', repo, latest, readyCode: compare.error.code, checkedAt };
  const counted = CompareFactsSchema.safeParse(compare.value.body);
  if (!counted.success) return { state: 'read', repo, latest, readyCode: PULLS_CODES.github, checkedAt };
  const pulls = pullsOfCommits(counted.data.commits.map(each => each.commit.message));
  return {
    state: 'read',
    repo,
    latest,
    ready: {
      branch: branch.data.default_branch,
      commits: counted.data.ahead_by,
      pulls: pulls.slice(0, MAX_READY_PULLS),
      morePulls: Math.max(0, pulls.length - MAX_READY_PULLS),
      capped: counted.data.commits.length < counted.data.ahead_by,
    },
    checkedAt,
  };
}

/**
 * The release state of each repository, in the order given. Repositories are read a few at a time; once a read says the
 * account is paused no further one is asked and the rest answer `unread` with that reason. Never throws.
 */
export async function readReleases(
  github: Reader,
  scopes: readonly ReleaseScope[],
  nowMs: () => number,
): Promise<readonly ReleaseEntry[]> {
  const entries: ReleaseEntry[] = [];
  let paused = false;
  for (let at = 0; at < scopes.length; at += AT_ONCE) {
    const batch = await Promise.all(
      scopes
        .slice(at, at + AT_ONCE)
        .map(async scope =>
          paused
            ? failed(scope.repo, PULLS_CODES.paused)
            : await readRepo(github, scope, nowMs).catch(() => failed(scope.repo, PULLS_CODES.github)),
        ),
    );
    for (const entry of batch) if (entry.state === 'unread' && entry.code === PULLS_CODES.paused) paused = true;
    entries.push(...batch);
  }
  return entries;
}
