/**
 * What the watch holds of a repository's DEFAULT BRANCH and its newest release, and its newest workflow runs (CI tab, project
 * cards). Every read goes through the one guarded client: conditional (a quiet repository costs `304`s), paced and stopped by the
 * rate budget. A part that did not answer keeps its last good value and says why; it never fails the repository, so the PRs
 * are never stopped or emptied by it. Texts strangers wrote (a commit line, a name, a branch) are cleaned and cut like a PR title.
 */
import { err, ok, type Result } from '@ferretry/std';
import {
  PULLS_CODES,
  WatchedCommitSchema,
  WatchedMainSchema,
  WatchedReleaseSchema,
  WatchedRunSchema,
  type WatchedCommit,
  type WatchedMain,
  type WatchedRelease,
  type WatchedRun,
} from '../../../contract/index.ts';
import type { GithubClient, ReadFailure } from '../../adapters/github/client.ts';
import { ReleaseFactsSchema, RepoFactsSchema } from '../releases/read.ts';
import { foldCi, type CiSignal } from './ci-fold.ts';
import {
  CheckRunsSchema,
  parseEach,
  RawCommitSchema,
  RawRunSchema,
  WorkflowRunsSchema,
  type RawRun,
} from './github-shapes.ts';
import { cleanTitle } from './words.ts';

type Reader = Pick<GithubClient, 'get'>;

/** How many runs and commits are kept per repository. */
export const MAX_RUNS = 30;
const MAX_COMMITS = 5;
/** The branch name and the newest release are asked at most this often (they rarely move). */
export const SLOW_EVERY_MS = 5 * 60_000;
const URL_OK = /^https:\/\/[^\s]{1,480}$/u;

const cut = (text: string, max: number): string => cleanTitle(text).slice(0, max);
const urlOf = (url: string | undefined): { readonly url?: string } =>
  url !== undefined && URL_OK.test(url) ? { url } : {};
const byOf = (login: string | undefined): { readonly by?: string } =>
  login === undefined || login.length === 0 ? {} : { by: login.slice(0, 100) };

export interface RepoScope {
  readonly project: string;
  readonly account: Parameters<Reader['get']>[0]['account'];
  readonly owner: string;
  readonly name: string;
}
const base = (scope: RepoScope): string => `/repos/${scope.owner}/${scope.name}`;

/** The newest runs of any branch as the tab draws them; a run that does not fit the shape is skipped. */
export function runsOf(raws: readonly RawRun[]): WatchedRun[] {
  const out: WatchedRun[] = [];
  for (const raw of raws.slice(0, MAX_RUNS)) {
    const sha = raw.head_sha?.toLowerCase();
    const built = WatchedRunSchema.safeParse({
      id: raw.id,
      name: cut(raw.name ?? '', 100),
      title: cut(raw.display_title ?? '', 200),
      branch: cut(raw.head_branch ?? '', 255),
      ...(sha !== undefined && /^[0-9a-f]{7,64}$/u.test(sha) ? { headSha: sha } : {}),
      event: cut(raw.event ?? '', 40),
      ci: foldCi([raw]),
      startedAt: raw.run_started_at ?? raw.created_at,
      updatedAt: raw.updated_at,
      ...byOf(raw.actor?.login),
      ...urlOf(raw.html_url),
    });
    if (built.success) out.push(built.data);
  }
  return out;
}

/** The raw runs of a `actions/runs` answer that parse, newest first as GitHub lists them. */
export const rawRunsOf = (body: unknown): RawRun[] =>
  parseEach(
    Array.isArray((body as { workflow_runs?: unknown } | null)?.workflow_runs)
      ? ((body as { workflow_runs: unknown[] }).workflow_runs ?? [])
      : [],
    RawRunSchema,
  );

async function bodyOf(github: Reader, scope: RepoScope, path: string): Promise<Result<unknown, ReadFailure>> {
  const read = await github.get({ project: scope.project, account: scope.account, path });
  if (read.ok) return ok(read.value.body);
  // A missing sub-resource (Actions off) is an answer: empty.
  return read.error.code === PULLS_CODES.notFound ? ok({}) : err(read.error);
}

/**
 * Main: the default branch's newest commits and the CI word of the newest. The word folds the check runs AND workflow runs
 * of THAT commit only, so a running one is `running`, a commit with no run at all is `none` (never the green before it), and
 * a page that did not answer gives no word at all (`undefined`, drawn "not read"), never `passing`.
 */
/** What an earlier look held, and what this look already knows, so main's two check reads are made only when they can have moved. */
export interface MainLook {
  readonly held?: WatchedMain | undefined;
  /** The runs this look read (undefined: that read failed). */
  readonly runsNow?: readonly WatchedRun[] | undefined;
  readonly heldRuns?: readonly WatchedRun[] | undefined;
  /** The five-minute check is due: a check that is not a workflow run (a third-party status) is read again. */
  readonly slowDue?: boolean;
}

/** While a commit's CI runs, its check pages are read at most this often. */
const CHECKS_EVERY_MS = 60_000;
const TERMINAL = new Set<string>(['passing', 'failing', 'cancelled', 'none']);
const runsOfCommit = (runs: readonly WatchedRun[] | undefined, sha: string): string =>
  (runs ?? [])
    .filter(run => run.headSha === sha)
    .map(run => `${run.id}:${run.ci}:${run.updatedAt}`)
    .sort()
    .join(',');

export async function readMain(
  github: Reader,
  scope: RepoScope,
  branch: string,
  at: string,
  look: MainLook = {},
): Promise<Result<WatchedMain, ReadFailure>> {
  const branchName = cut(branch, 255);
  const list = await github.get({
    project: scope.project,
    account: scope.account,
    path: `${base(scope)}/commits?per_page=${MAX_COMMITS}`,
  });
  // GitHub answers 409 for a repository with no commit: looked, and there is none.
  if (!list.ok && list.error.status === 409)
    return ok(WatchedMainSchema.parse({ branch: branchName, commits: [], ci: 'none', lookedAt: at }));
  if (!list.ok) return err(list.error);
  const commits: WatchedCommit[] = [];
  for (const raw of parseEach(Array.isArray(list.value.body) ? list.value.body : [], RawCommitSchema)) {
    const when = raw.commit.committer?.date ?? raw.commit.author?.date;
    const built = WatchedCommitSchema.safeParse({
      sha: raw.sha.toLowerCase(),
      line: cut(raw.commit.message.split('\n')[0] ?? '', 200),
      ...byOf(raw.author?.login ?? raw.committer?.login),
      at: when,
      ...urlOf(raw.html_url),
    });
    if (built.success) commits.push(built.data);
  }
  const newest = commits[0];
  if (newest === undefined)
    return ok(WatchedMainSchema.parse({ branch: branchName, commits: [], ci: 'none', lookedAt: at }));
  const { held } = look;
  const sameNewest = held?.commits[0]?.sha === newest.sha;
  // Nothing moved: the same newest commit, a finished word, its workflow runs as they were, and no five-minute check due.
  // Then its two check reads are not made (a commit that finished costs nothing more).
  if (
    sameNewest &&
    held?.ci !== undefined &&
    held.problem === undefined &&
    TERMINAL.has(held.ci) &&
    look.slowDue !== true &&
    look.runsNow !== undefined &&
    runsOfCommit(look.runsNow, newest.sha) === runsOfCommit(look.heldRuns, newest.sha)
  )
    return ok(WatchedMainSchema.parse({ ...held, branch: branchName, commits, lookedAt: at }));
  // While it runs (or is red while other jobs go on), its two check pages are read at most once a minute (the run list above already says when a workflow moved).
  if (
    sameNewest &&
    held?.ci !== undefined &&
    held.problem === undefined &&
    (!TERMINAL.has(held.ci) || held.ci === 'failing') &&
    held.checksAt !== undefined &&
    Date.parse(at) - Date.parse(held.checksAt) < CHECKS_EVERY_MS
  )
    return ok(WatchedMainSchema.parse({ ...held, branch: branchName, commits, lookedAt: at }));
  const [checks, runs] = await Promise.all([
    bodyOf(github, scope, `${base(scope)}/commits/${newest.sha}/check-runs?per_page=100`),
    bodyOf(github, scope, `${base(scope)}/actions/runs?head_sha=${newest.sha}&per_page=50`),
  ]);
  const missed = !checks.ok ? checks.error : !runs.ok ? runs.error : undefined;
  const signals: CiSignal[] = [
    ...(checks.ok ? (CheckRunsSchema.safeParse(checks.value).data?.check_runs ?? []) : []),
    ...(runs.ok ? (WorkflowRunsSchema.safeParse(runs.value).data?.workflow_runs ?? []) : []),
  ];
  return ok(
    WatchedMainSchema.parse({
      branch: branchName,
      commits,
      // A check page that did not answer: the same newest commit keeps its word and its last GOOD look beside the problem;
      // another commit has no word, and its "since" is still the last good look.
      ...(missed === undefined
        ? { ci: foldCi(signals), lookedAt: at, checksAt: at }
        : {
            ...(sameNewest && held?.ci !== undefined ? { ci: held.ci } : {}),
            lookedAt: held?.lookedAt ?? at,
            problem: missed.code.slice(0, 60),
          }),
    }),
  );
}

/** The default branch's name and the newest release: the two slow facts, asked together at most every {@link SLOW_EVERY_MS}. */
async function readSlow(
  github: Reader,
  scope: RepoScope,
  at: string,
): Promise<{
  readonly branch: Result<string, ReadFailure>;
  readonly release: Result<WatchedRelease, ReadFailure>;
}> {
  const [facts, latest] = await Promise.all([
    github.get({ project: scope.project, account: scope.account, path: base(scope) }),
    github.get({ project: scope.project, account: scope.account, path: `${base(scope)}/releases/latest` }),
  ]);
  const branch: Result<string, ReadFailure> = !facts.ok
    ? err(facts.error)
    : (() => {
        const parsed = RepoFactsSchema.safeParse(facts.value.body);
        return parsed.success
          ? ok(parsed.data.default_branch)
          : err({ code: PULLS_CODES.github, message: 'GitHub answered something unexpected' });
      })();
  if (!latest.ok) {
    // 404 = this repository has no release: looked, none.
    return {
      branch,
      release: latest.error.code === PULLS_CODES.notFound ? ok({ lookedAt: at }) : err(latest.error),
    };
  }
  const parsed = ReleaseFactsSchema.safeParse(latest.value.body);
  const when = parsed.success ? (parsed.data.published_at ?? parsed.data.created_at) : undefined;
  if (!parsed.success || when === undefined)
    return { branch, release: err({ code: PULLS_CODES.github, message: 'GitHub answered something unexpected' }) };
  const built = WatchedReleaseSchema.safeParse({
    tag: cut(parsed.data.tag_name, 255),
    at: when,
    ...urlOf(parsed.data.html_url),
    lookedAt: at,
  });
  return {
    branch,
    release: built.success
      ? ok(built.data)
      : err({ code: PULLS_CODES.github, message: 'GitHub answered something unexpected' }),
  };
}

export interface HeldParts {
  readonly main?: WatchedMain | undefined;
  readonly release?: WatchedRelease | undefined;
}

/**
 * Main and release for one look. `slowDue` says whether the branch name and release are asked now; when not, the held ones are
 * reused. A part that fails keeps what it held, marked with the code of ours; with nothing held it stays absent (never read).
 */
export async function readParts(
  github: Reader,
  scope: RepoScope,
  held: HeldParts,
  slowDue: boolean,
  at: string,
  runs: { readonly now?: readonly WatchedRun[] | undefined; readonly held?: readonly WatchedRun[] | undefined } = {},
): Promise<HeldParts> {
  let branch: string | undefined = held.main?.branch;
  let release: WatchedRelease | undefined = held.release;
  if (slowDue || branch === undefined) {
    const slow = await readSlow(github, scope, at);
    if (slow.branch.ok) branch = slow.branch.value;
    if (slow.release.ok) release = slow.release.value;
    else if (release !== undefined) release = { ...release, problem: slow.release.error.code.slice(0, 60) };
  }
  let main: WatchedMain | undefined = held.main;
  // After a failed look the main part waits for the five-minute check; the PRs go on and the old commits stay.
  const waiting = held.main?.problem !== undefined && !slowDue;
  if (waiting) {
    // keep what it held, still saying why
  } else if (branch !== undefined) {
    const read = await readMain(github, scope, branch, at, {
      held: held.main,
      runsNow: runs.now,
      heldRuns: runs.held,
      slowDue,
    });
    if (read.ok) main = read.value;
    else if (main !== undefined) main = { ...main, problem: read.error.code.slice(0, 60) };
  } else if (main !== undefined) main = { ...main, problem: PULLS_CODES.github };
  return { ...(main === undefined ? {} : { main }), ...(release === undefined ? {} : { release }) };
}
