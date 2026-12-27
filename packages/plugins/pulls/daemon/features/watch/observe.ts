import { err, ok, type Result } from '@ferretry/std';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import {
  PULLS_CODES,
  WatchedPullSchema,
  type RepoRef,
  type WatchedMain,
  type WatchedPull,
  type WatchedRelease,
  type WatchedRun,
} from '../../../contract/index.ts';
import type { GithubClient, PagedAnswer, ReadAnswer, ReadFailure, Reading } from '../../adapters/github/client.ts';
import { nextPagePath } from '../../adapters/github/link.ts';
import { fingerprintChecks, foldCi, isActiveSignal, type CiSignal } from './ci-fold.ts';
import {
  CheckRunsSchema,
  parseEach,
  RawPullSchema,
  RawReviewSchema,
  WorkflowRunsSchema,
  type RawPull,
} from './github-shapes.ts';
import { readParts, rawRunsOf, runsOf, MAX_RUNS } from './main-read.ts';
import { foldReviews } from './review-fold.ts';

/** How many open PRs one repository's watch looks at: the most recently updated. A bound, not a promise of all. */
const MAX_WATCHED_PULLS = 30;
/**
 * How many PRs one repository's snapshot keeps: what is open now plus the own PRs an earlier look held that could not be
 * ended yet. The snapshot's schema allows 100, so a repository holding more keeps its newest 100.
 */
const MAX_RETAINED_PULLS = 100;
/** Requests made at once for one repository: the account's one connection is not a firehose. */
const AT_ONCE = 5;
const COMMENT_PAGES = 3;
const URL_OK = /^https:\/\/[^\s]{1,480}$/u;

export interface WatchTarget {
  readonly project: string;
  readonly repo: RepoRef;
  readonly account: GitAccountId;
  /** The connected account's GitHub login: "mine" and "asked of me" are about this person. */
  readonly login: string;
}

/** A PR the watch last saw open and no longer finds: how it ended. */
export interface Ended {
  readonly pull: WatchedPull;
  readonly merged: boolean;
}

export interface Observation {
  /** Open now, plus any earlier PR whose end could not be read yet (it is looked at again next tick). */
  readonly pulls: readonly WatchedPull[];
  readonly ended: readonly Ended[];
  /** Workflow runs queued or running in the repository now, whether or not a PR is open for them. */
  readonly activeRuns: number;
  /** More open PRs than `pulls` holds: GitHub's answer to the list said there is a next page (no extra question). */
  readonly morePulls?: boolean;
  /** The newest runs of any branch from the SAME read as `activeRuns` (no second question). Held as they were when that read failed. */
  readonly runs?: readonly WatchedRun[];
  readonly runsAt?: string;
  readonly runsProblem?: string;
  readonly runsFull?: boolean;
  readonly main?: WatchedMain;
  readonly release?: WatchedRelease;
}

/** What an earlier look held of the parts a failed read must keep, and what this look may ask. Absent: main and release are not read. */
export interface LookContext {
  readonly held: {
    readonly runs?: readonly WatchedRun[] | undefined;
    readonly runsAt?: string | undefined;
    readonly runsFull?: boolean | undefined;
    readonly runsProblem?: string | undefined;
    readonly activeRuns?: number | undefined;
    readonly main?: WatchedMain | undefined;
    readonly release?: WatchedRelease | undefined;
  };
  readonly nowIso: string;
  /** The default branch name and the newest release are asked now (at most every five minutes). */
  readonly slowDue: boolean;
}

type Reader = Pick<GithubClient, 'get' | 'getAll'>;

/** Whether the project still reads this repository as this account, as it is RIGHT NOW (asked afresh each time). */
export type LinkGuard = () => Promise<boolean>;

/** What a read answers when the link went before it was made: nothing was asked of GitHub. The caller drops the look. */
const LINK_GONE: ReadFailure = {
  code: PULLS_CODES.noAccount,
  message: 'the project no longer reads this repository as this account',
};

/**
 * The ONE place the link is rechecked: every GitHub read of an observation (the list, each sub-resource, each page of a
 * paged list, each ended-PR lookup) goes through this reader, so none can start after the link was removed.
 */
function guarded(github: Reader, linked: LinkGuard): Reader {
  const get = async (reading: Reading): Promise<Result<ReadAnswer, ReadFailure>> =>
    (await linked()) ? github.get(reading) : err(LINK_GONE);
  const getAll = async (reading: Reading, maxPages = 1): Promise<Result<PagedAnswer, ReadFailure>> => {
    const items: unknown[] = [];
    let path: string | undefined = reading.path;
    let allCached = true;
    for (let page = 0; page < maxPages && path !== undefined; page += 1) {
      const read = await get({ ...reading, path });
      if (!read.ok) return read;
      if (!Array.isArray(read.value.body))
        return err({ code: PULLS_CODES.github, message: 'GitHub answered something other than a list' });
      items.push(...(read.value.body as unknown[]));
      allCached &&= read.value.fromCache;
      path = nextPagePath(read.value.link);
    }
    return ok({ items, fromCache: allCached, truncated: path !== undefined });
  };
  return { get, getAll };
}

const base = (target: WatchTarget): string => `/repos/${target.repo.owner}/${target.repo.name}`;

/** A read of a sub-resource: a missing one (Actions off, no checks) is empty, anything else fails the repository. */
async function listOf(
  github: Reader,
  target: WatchTarget,
  path: string,
  pages = 1,
): Promise<Result<readonly unknown[], ReadFailure>> {
  const read = await github.getAll({ project: target.project, account: target.account, path }, pages);
  if (read.ok) return ok(read.value.items);
  return read.error.code === PULLS_CODES.notFound ? ok([]) : err(read.error);
}

async function objectOf(github: Reader, target: WatchTarget, path: string): Promise<Result<unknown, ReadFailure>> {
  const read = await github.get({ project: target.project, account: target.account, path });
  if (read.ok) return ok(read.value.body);
  return read.error.code === PULLS_CODES.notFound ? ok({}) : err(read.error);
}

async function describe(
  github: Reader,
  target: WatchTarget,
  raw: RawPull,
): Promise<Result<WatchedPull | undefined, ReadFailure>> {
  const sha = raw.head.sha.toLowerCase();
  const prefix = base(target);
  const mine = raw.user?.login.toLowerCase() === target.login.toLowerCase();
  const [checks, runs, reviews, comments] = await Promise.all([
    objectOf(github, target, `${prefix}/commits/${sha}/check-runs?per_page=100`),
    objectOf(github, target, `${prefix}/actions/runs?head_sha=${sha}&per_page=50`),
    listOf(github, target, `${prefix}/pulls/${raw.number}/reviews?per_page=100`),
    mine ? listOf(github, target, `${prefix}/issues/${raw.number}/comments?per_page=100`, COMMENT_PAGES) : ok([]),
  ]);
  if (!checks.ok) return err(checks.error);
  if (!runs.ok) return err(runs.error);
  if (!reviews.ok) return err(reviews.error);
  if (!comments.ok) return err(comments.error);
  const signals: CiSignal[] = [
    ...(CheckRunsSchema.safeParse(checks.value).data?.check_runs ?? []),
    ...(WorkflowRunsSchema.safeParse(runs.value).data?.workflow_runs ?? []),
  ];
  const requested = raw.requested_reviewers ?? [];
  const avatar = raw.user?.avatar_url;
  const built = WatchedPullSchema.safeParse({
    repo: target.repo,
    number: raw.number,
    title: raw.title.slice(0, 1024),
    author: {
      login: raw.user?.login ?? 'ghost',
      ...(avatar !== undefined && URL_OK.test(avatar) ? { avatarUrl: avatar } : {}),
    },
    state: 'open',
    draft: raw.draft === true,
    review: foldReviews(parseEach(reviews.value, RawReviewSchema), requested.length),
    ci: foldCi(signals),
    headSha: sha,
    headRef: raw.head.ref.slice(0, 255),
    baseRef: raw.base.ref.slice(0, 255),
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    url: raw.html_url,
    mine,
    requestedMe: requested.some(user => user.login.toLowerCase() === target.login.toLowerCase()),
    comments: mine ? comments.value.length : 0,
    checks: fingerprintChecks([
      ...(CheckRunsSchema.safeParse(checks.value).data?.check_runs ?? []),
      ...(WorkflowRunsSchema.safeParse(runs.value).data?.workflow_runs ?? []),
    ]),
  });
  return ok(built.success ? built.data : undefined);
}

/** How many branch-named PR lookups one look makes at most (a poke names few; this bounds a hostile list). */
const MAX_BRANCH_LOOKUPS = 8;

/**
 * The PRs of the branches an edge named, read DIRECTLY (not through the newest-30 list): an open one is described and kept
 * even when it is past that window, one that just ended is returned as ended when it is one of the account's own.
 */
async function resolveBranches(
  github: Reader,
  target: WatchTarget,
  branches: readonly string[],
  open: Set<number>,
  known: ReadonlySet<number>,
): Promise<Result<{ readonly pulls: WatchedPull[]; readonly ended: Ended[] }, ReadFailure>> {
  const pulls: WatchedPull[] = [];
  const ended: Ended[] = [];
  for (const branch of branches.slice(0, MAX_BRANCH_LOOKUPS)) {
    const head = encodeURIComponent(`${target.repo.owner}:${branch}`);
    const read = await github.get({
      project: target.project,
      account: target.account,
      path: `${base(target)}/pulls?state=all&head=${head}&sort=updated&direction=desc&per_page=5`,
    });
    if (!read.ok) return err(read.error);
    for (const raw of parseEach(Array.isArray(read.value.body) ? read.value.body : [], RawPullSchema)) {
      if (raw.state === 'open') {
        if (open.has(raw.number)) continue;
        const one = await describe(github, target, raw);
        if (!one.ok) return err(one.error);
        open.add(raw.number);
        if (one.value !== undefined) pulls.push(one.value);
      } else if (!known.has(raw.number) && raw.user?.login.toLowerCase() === target.login.toLowerCase()) {
        // Never seen open, and already over: told once, as it ended.
        const one = await describe(github, target, raw);
        if (!one.ok) return err(one.error);
        const merged = raw.merged_at !== null && raw.merged_at !== undefined;
        if (one.value !== undefined)
          ended.push({ pull: { ...one.value, state: merged ? 'merged' : 'closed' }, merged });
      }
    }
  }
  return ok({ pulls, ended });
}

type RunsLook = Result<
  { readonly active: number; readonly runs: readonly WatchedRun[]; readonly full: boolean },
  ReadFailure
>;

/** The newest runs of ANY branch, from ONE conditional read of the repository's latest runs: the count that keeps it hot and the rows the CI tab draws. */
async function runsRead(github: Reader, target: WatchTarget): Promise<RunsLook> {
  const read = await objectOf(github, target, `${base(target)}/actions/runs?per_page=${MAX_RUNS}`);
  if (!read.ok) return err(read.error);
  // The count reads only status and conclusion, so a run the rows below cannot draw still keeps the repository hot.
  const active = (WorkflowRunsSchema.safeParse(read.value).data?.workflow_runs ?? []).filter(isActiveSignal).length;
  // Count what GitHub SENT, not what is kept: a full page means the oldest commit in it may have lost workflows over the edge.
  const sent = (read.value as { workflow_runs?: unknown } | null)?.workflow_runs;
  return ok({ active, runs: runsOf(rawRunsOf(read.value)), full: Array.isArray(sent) && sent.length >= MAX_RUNS });
}

/**
 * One repository, now. Reads the open PRs (most recently updated first, up to {@link MAX_WATCHED_PULLS}) and for each its
 * head commit's check and workflow runs and its reviews, and, for the account's own PRs, the conversation's comments. Every
 * read goes through the one client: conditional, so a quiet repository costs `304`s.
 *
 * ANY failed read fails the repository (`err`), so the caller keeps what it saw last and tells nobody anything: a PR is
 * never reported merged because a read failed. The one exception is a missing sub-resource (a repository with Actions
 * off), which reads as empty. Every read first asks `linked` afresh: a link removed mid-pass means no further read, and the
 * result is `err(LINK_GONE)`.
 */
export async function observeRepo(
  client: Reader,
  target: WatchTarget,
  previous: readonly WatchedPull[],
  linked: LinkGuard,
  branches: readonly string[] = [],
  context?: LookContext,
): Promise<Result<Observation, ReadFailure>> {
  const github = guarded(client, linked);
  const list = await github.get({
    project: target.project,
    account: target.account,
    path: `${base(target)}/pulls?state=open&sort=updated&direction=desc&per_page=${MAX_WATCHED_PULLS}`,
  });
  if (!list.ok) return err(list.error);
  const raws = parseEach(Array.isArray(list.value.body) ? list.value.body : [], RawPullSchema).slice(
    0,
    MAX_WATCHED_PULLS,
  );
  const pulls: WatchedPull[] = [];
  // A batch at a time, and no further batch once one failed: a throttled or failing GitHub is not asked for the rest.
  for (let at = 0; at < raws.length; at += AT_ONCE) {
    const batch = await Promise.all(raws.slice(at, at + AT_ONCE).map(raw => describe(github, target, raw)));
    for (const one of batch) {
      if (!one.ok) return err(one.error);
      if (one.value !== undefined) pulls.push(one.value);
    }
  }

  // The branches an edge named: their PRs are read directly, so one past the newest 30 (or just merged) is still checked.
  const known = new Set(previous.map(old => old.number));
  const named = await resolveBranches(github, target, branches, new Set(raws.map(raw => raw.number)), known);
  if (!named.ok) return err(named.error);
  pulls.push(...named.value.pulls);
  // CI where no PR is open: one conditional read of the latest runs, for every repository.
  // A failed read of it keeps the runs held before and says why: the PRs are never stopped by it.
  // After a failed read the runs wait for the five-minute check (the PRs go on); the old runs stay and say why.
  const waiting = context?.held.runsProblem !== undefined && !context.slowDue;
  const runsLook: RunsLook = waiting
    ? err({
        code: context?.held.runsProblem as ReadFailure['code'],
        message: 'the runs wait for the next five-minute check',
      })
    : await runsRead(github, target);

  // An own PR that is no longer in the list: closed, merged, or only past the first page. Ask GitHub which.
  const open = new Set([...raws.map(raw => raw.number), ...named.value.pulls.map(pull => pull.number)]);
  const ended: Ended[] = [...named.value.ended];
  let failing = false;
  for (const old of previous) {
    if (open.has(old.number) || !old.mine) continue;
    // One read that did not answer ends the asking: the rest are kept as they were and looked at again next tick.
    if (failing) {
      pulls.push(old);
      continue;
    }
    const read = await github.get({
      project: target.project,
      account: target.account,
      path: `${base(target)}/pulls/${old.number}`,
    });
    failing = !read.ok;
    const raw = read.ok ? RawPullSchema.safeParse(read.value.body) : undefined;
    if (raw === undefined || !raw.success) {
      pulls.push(old);
      continue;
    }
    if (raw.data.state === 'open') {
      // Still open, only past the newest-30 window: read it afresh so it never goes stale.
      const fresh = await describe(github, target, raw.data);
      failing = !fresh.ok;
      pulls.push(fresh.ok && fresh.value !== undefined ? fresh.value : old);
      continue;
    }
    ended.push({ pull: old, merged: raw.data.merged_at !== null && raw.data.merged_at !== undefined });
  }
  // Bounded before anything is published or written: the newest PRs stay.
  const kept =
    pulls.length > MAX_RETAINED_PULLS
      ? [...pulls].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX_RETAINED_PULLS)
      : pulls;
  const scope = { project: target.project, account: target.account, owner: target.repo.owner, name: target.repo.name };
  const parts =
    context === undefined
      ? {}
      : await readParts(github, scope, context.held, context.slowDue, context.nowIso, {
          now: runsLook.ok ? runsLook.value.runs : undefined,
          held: context.held.runs,
        });
  const runsPart = runsLook.ok
    ? {
        runs: runsLook.value.runs,
        ...(context === undefined ? {} : { runsAt: context.nowIso }),
        ...(runsLook.value.full ? { runsFull: true } : {}),
      }
    : {
        ...(context?.held.runs === undefined ? {} : { runs: context.held.runs }),
        ...(context?.held.runsAt === undefined ? {} : { runsAt: context.held.runsAt }),
        ...(context?.held.runsFull === true ? { runsFull: true } : {}),
        runsProblem: runsLook.error.code.slice(0, 60),
      };
  return ok({
    pulls: kept,
    ended,
    activeRuns: runsLook.ok ? runsLook.value.active : (context?.held.activeRuns ?? 0),
    ...(nextPagePath(list.value.link) === undefined ? {} : { morePulls: true }),
    ...runsPart,
    ...parts,
  });
}
