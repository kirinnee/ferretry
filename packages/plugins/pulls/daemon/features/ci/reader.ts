import { err, ok, type Result } from '@ferretry/std';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import { type CiRun, PULLS_CODES, type RepoRef } from '../../../contract/index.ts';
import { buildCheckRun, buildRun, type ActionsJobInput } from '../../../contract/ci-timing.ts';
import { nextPage, nextPagePath } from '../../adapters/github/link.ts';
import type { GithubClient, ReadFailure } from '../../adapters/github/client.ts';
import {
  baseRefOf,
  openOf,
  repoIdOf,
  classifyCheckRun,
  headShaOf,
  mergeStateOf,
  listUnder,
  readCheckRun,
  readJob,
  readRun,
} from './payloads.ts';
import type { ActionsRunInput } from '../../../contract/ci-timing.ts';
import { isCount, isRecord } from './complete.ts';

/** Whose cache an answer is kept in, which repository, and which account reads it. */
export interface CiScope {
  readonly project: string;
  readonly account: GitAccountId;
  readonly repo: RepoRef;
}

/** The most runs one commit lists, the most job pages one run reads, and the most jobs one run keeps. */
const MAX_RUNS = 30;
const MAX_JOB_PAGES = 3;
const MAX_JOBS = 256;
/** The most check-run pages a COMPLETE read follows (100 to a page), and the most check runs it keeps. */
const MAX_CHECK_PAGES = 3;
const MAX_CHECK_RUNS = 300;

/** A read that answered but cannot be called whole: it says why in a sentence (a `CiReader` that asks for complete reads only). */
export interface Incomplete extends ReadFailure {
  readonly incomplete: true;
}
const incomplete = (message: string): Incomplete => ({ code: PULLS_CODES.github, message, incomplete: true });
export const isIncomplete = (failure: ReadFailure): failure is Incomplete => 'incomplete' in failure;

/**
 * What a reader may be asked for. `complete`: the answer of `runs` is only given when it is the whole of what GitHub holds
 * for the commit: every list has its wrapper and `total_count`, every entry parses, no list is longer than the pages and
 * limits read, and every run that was re-run reads all its attempts' jobs. Anything less is an {@link Incomplete} error.
 * Off, `runs` is the lenient read the runs screen draws (an entry that does not parse is dropped). Only the `ciRuns` port
 * turns it on.
 */
export interface CiReaderOptions {
  readonly complete?: boolean;
}

const wrong = (): ReadFailure => ({ code: PULLS_CODES.github, message: 'GitHub answered with an error' });

/**
 * CI data from GitHub's Actions and checks endpoints, through the one `GithubClient` (ETag reads, one rate budget), folded
 * into `CiRun`s by `lib/ci-timing.ts`. A job's log is read by `log-route.ts`, through the account seam, never here.
 */
/** A head commit; for a pull request also what its own answer says of mergeability and its base branch. */
export interface CiHead {
  readonly sha: string;
  readonly mergeState?: 'dirty' | 'clean' | 'unknown';
  readonly base?: string;
  /** For a pull request: whether its answer says it is open (closed and merged are not); absent when it does not say. */
  readonly open?: boolean;
  /** For a pull request: the GitHub id of its repository (a rename keeps it); absent when the answer does not say. */
  readonly repoId?: number;
}

export class CiReader {
  constructor(
    private readonly github: Pick<GithubClient, 'get'>,
    private readonly nowMs: () => number,
    private readonly options: CiReaderOptions = {},
  ) {}

  /** The head commit of a pull request, or of a branch. */
  async headSha(scope: CiScope, by: { pr: number } | { branch: string }): Promise<Result<string, ReadFailure>> {
    const head = await this.head(scope, by);
    return head.ok ? ok(head.value.sha) : head;
  }

  /** The head commit of a pull request or a branch, and for a pull request what its own answer says of its base (never for a branch). */
  async head(scope: CiScope, by: { pr: number } | { branch: string }): Promise<Result<CiHead, ReadFailure>> {
    const base = `/repos/${scope.repo.owner}/${scope.repo.name}`;
    const isPull = 'pr' in by;
    const path = isPull ? `${base}/pulls/${by.pr}` : `${base}/branches/${encodeURIComponent(by.branch)}`;
    const read = await this.github.get({ project: scope.project, account: scope.account, path });
    if (!read.ok) return read;
    const sha = headShaOf(read.value.body, isPull ? 'pull' : 'branch');
    if (sha === undefined) return err(wrong());
    const baseRef = baseRefOf(read.value.body);
    const open = openOf(read.value.body);
    const repoId = repoIdOf(read.value.body);
    return ok({
      sha,
      ...(isPull
        ? {
            mergeState: mergeStateOf(read.value.body),
            ...(open === undefined ? {} : { open }),
            ...(repoId === undefined ? {} : { repoId }),
            ...(baseRef === undefined ? {} : { base: baseRef }),
          }
        : {}),
    });
  }

  /** Every run of a commit (GitHub Actions with their jobs and steps, then other CI as one bar each), newest first. */
  async runs(scope: CiScope, sha: string): Promise<Result<readonly CiRun[], ReadFailure>> {
    return this.options.complete === true ? await this.#completeRuns(scope, sha) : await this.#lenientRuns(scope, sha);
  }

  async #lenientRuns(scope: CiScope, sha: string): Promise<Result<readonly CiRun[], ReadFailure>> {
    const base = `/repos/${scope.repo.owner}/${scope.repo.name}`;
    const reading = { project: scope.project, account: scope.account };
    const [listed, checks] = await Promise.all([
      this.github.get({ ...reading, path: `${base}/actions/runs?head_sha=${sha}&per_page=${MAX_RUNS}` }),
      this.github.get({ ...reading, path: `${base}/commits/${sha}/check-runs?per_page=100` }),
    ]);
    if (!listed.ok) return listed;
    if (!checks.ok) return checks;
    const runs = listUnder(listed.value.body, 'workflow_runs')
      .flatMap(raw => {
        const run = readRun(raw);
        return run === undefined ? [] : [run];
      })
      .slice(0, MAX_RUNS);
    const withJobs = await Promise.all(
      runs.map(async run => {
        const jobs = await this.#jobs(scope, `${base}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
        return jobs.ok ? ok({ run, jobs: jobs.value }) : jobs;
      }),
    );
    const now = this.nowMs();
    const built: CiRun[] = [];
    for (const item of withJobs) {
      if (!item.ok) return item;
      built.push(buildRun(item.value.run, item.value.jobs, now));
    }
    for (const raw of listUnder(checks.value.body, 'check_runs')) {
      const check = readCheckRun(raw);
      if (check !== undefined) built.push(buildCheckRun(check, sha, now));
    }
    return ok(built.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id));
  }

  /**
   * The commit's runs as a COMPLETE read: the same three endpoints and page caps, but a list that is short, malformed, cut or
   * longer than a limit is an {@link Incomplete} error, never a shorter list. A run listed as re-run (attempt above 1) reads
   * its jobs with `filter=all`, and each attempt becomes its own `CiRun` (same id), so an earlier attempt's result is not
   * hidden by a later one that was cancelled or skipped.
   */
  async #completeRuns(scope: CiScope, sha: string): Promise<Result<readonly CiRun[], ReadFailure>> {
    const base = `/repos/${scope.repo.owner}/${scope.repo.name}`;
    const [listed, checks] = await Promise.all([
      this.#listAll(
        scope,
        `${base}/actions/runs?head_sha=${sha}&per_page=${MAX_RUNS}`,
        'workflow_runs',
        'workflow run',
        1,
        MAX_RUNS,
        raw => {
          const run = readRun(raw);
          return run === undefined ? undefined : { id: run.id, item: run };
        },
      ),
      this.#listAll(
        scope,
        `${base}/commits/${sha}/check-runs?filter=all&per_page=100`,
        'check_runs',
        'check run',
        MAX_CHECK_PAGES,
        MAX_CHECK_RUNS,
        raw => {
          const entry = classifyCheckRun(raw);
          if (entry.kind === 'bad') return undefined;
          // A GitHub Actions job's own check run is kept: it is a run the head has (`newestPerCheck` counts it once with its job).
          return { id: entry.check.id, item: entry.check };
        },
      ),
    ]);
    if (!listed.ok) return listed;
    if (!checks.ok) return checks;
    const withJobs = await Promise.all(
      listed.value.map(async run => {
        const filter = run.runAttempt > 1 ? 'all' : 'latest';
        const jobs = await this.#listAll(
          scope,
          `${base}/actions/runs/${run.id}/jobs?filter=${filter}&per_page=100`,
          'jobs',
          'job',
          MAX_JOB_PAGES,
          MAX_JOBS,
          raw => {
            const job = readJob(raw);
            // An attempt that is there but unreadable names no attempt, so the job cannot be placed.
            const odd = isRecord(raw) && raw.run_attempt !== undefined && job?.runAttempt === undefined;
            return job === undefined || odd ? undefined : { id: job.id, item: job };
          },
        );
        if (!jobs.ok) return jobs;
        // Read after the run list: a re-run that began in between hides the earlier attempts from `filter=latest`.
        if (jobs.value.some(job => (job.runAttempt ?? 0) > run.runAttempt))
          return err(incomplete('a re-run started while this was reading'));
        if (filter === 'all' && jobs.value.some(job => job.runAttempt === undefined))
          return err(incomplete('GitHub listed a job of a re-run without its attempt'));
        return ok({ run, jobs: jobs.value });
      }),
    );
    const now = this.nowMs();
    const built: CiRun[] = [];
    for (const item of withJobs) {
      if (!item.ok) return item;
      built.push(...attempts(item.value.run, item.value.jobs, now));
    }
    for (const check of checks.value) built.push(buildCheckRun(check, sha, now));
    return ok(built.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id));
  }

  /**
   * One list read to its end for a complete read: `first` and the pages `Link` names, at most `pages` of them. The list must
   * be an object holding `key` as an array and a numeric `total_count`, every entry must parse (`parse` answers the
   * entry's id, and the item to keep, or nothing for an entry to drop on purpose), no next page may be left or unusable, the
   * distinct entries must reach `total_count`, and there may be no more than `limit` of them.
   */
  async #listAll<T>(
    scope: CiScope,
    first: string,
    key: string,
    what: string,
    pages: number,
    limit: number,
    parse: (raw: unknown) => { readonly id: number; readonly item?: T } | undefined,
  ): Promise<Result<readonly T[], ReadFailure>> {
    const items: T[] = [];
    const seen = new Set<number>();
    let total = 0;
    let path: string | undefined = first;
    for (let page = 0; path !== undefined; page += 1) {
      if (page === pages)
        return err(incomplete(`GitHub lists more ${what}s than the ${pages} page${pages === 1 ? '' : 's'} this reads`));
      const read: Result<{ body: unknown; link?: string }, ReadFailure> = await this.github.get({
        project: scope.project,
        account: scope.account,
        path,
      });
      if (!read.ok) return read;
      const { body } = read.value;
      const list = isRecord(body) ? body[key] : undefined;
      if (!Array.isArray(list) || !isRecord(body) || !isCount(body.total_count))
        return err(incomplete(`GitHub answered the ${what} list without the list or its total`));
      for (const raw of list as unknown[]) {
        const entry = parse(raw);
        if (entry === undefined) return err(incomplete(`GitHub listed a ${what} this cannot read`));
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        if (entry.item !== undefined) items.push(entry.item);
      }
      total = Math.max(total, body.total_count);
      const next = nextPage(read.value.link);
      if (next.kind === 'bad') return err(incomplete(`the ${what} list links a next page that cannot be followed`));
      path = next.kind === 'next' ? next.path : undefined;
    }
    if (seen.size < total) return err(incomplete(`GitHub has ${total} ${what}s and listed ${seen.size}`));
    if (seen.size > limit) return err(incomplete(`GitHub lists more ${what}s than the ${limit} this keeps`));
    return ok(items);
  }

  /** One run with its jobs and steps: the latest attempt, or the `attempt` asked for (a re-run keeps the earlier ones). */
  async run(scope: CiScope, runId: number, attempt?: number): Promise<Result<CiRun, ReadFailure>> {
    const base = `/repos/${scope.repo.owner}/${scope.repo.name}/actions/runs/${runId}`;
    const one = attempt === undefined ? base : `${base}/attempts/${attempt}`;
    const read = await this.github.get({ project: scope.project, account: scope.account, path: one });
    if (!read.ok) return read;
    const run = readRun(read.value.body);
    if (run === undefined) return err(wrong());
    const jobsPath = attempt === undefined ? `${base}/jobs?filter=latest&per_page=100` : `${one}/jobs?per_page=100`;
    const jobs = await this.#jobs(scope, jobsPath);
    if (!jobs.ok) return jobs;
    return ok(buildRun(run, jobs.value, this.nowMs()));
  }

  /** One job with its steps (names, conclusions and times), for the log screen. */
  async job(scope: CiScope, jobId: number): Promise<Result<ActionsJobInput, ReadFailure>> {
    const path = `/repos/${scope.repo.owner}/${scope.repo.name}/actions/jobs/${jobId}`;
    const read = await this.github.get({ project: scope.project, account: scope.account, path });
    if (!read.ok) return read;
    const job = readJob(read.value.body);
    return job === undefined ? err(wrong()) : ok(job);
  }

  /** A run's jobs, following `Link` for at most three pages (the contract keeps 256 jobs). */
  async #jobs(scope: CiScope, first: string): Promise<Result<readonly ActionsJobInput[], ReadFailure>> {
    const jobs: ActionsJobInput[] = [];
    let path: string | undefined = first;
    for (let page = 0; page < MAX_JOB_PAGES && path !== undefined; page += 1) {
      const read: Result<{ body: unknown; link?: string }, ReadFailure> = await this.github.get({
        project: scope.project,
        account: scope.account,
        path,
      });
      if (!read.ok) return read;
      for (const raw of listUnder(read.value.body, 'jobs')) {
        const job = readJob(raw);
        if (job !== undefined) jobs.push(job);
      }
      path = nextPagePath(read.value.link);
    }
    return ok(jobs.slice(0, MAX_JOBS));
  }
}

/**
 * A re-run's jobs by attempt, each as a `CiRun` of its own (the same run id): the listed attempt is the run as listed, an
 * earlier one is a finished run of its jobs, starting when its first job did. An earlier attempt with no jobs adds nothing.
 */
function attempts(run: ActionsRunInput, jobs: readonly ActionsJobInput[], nowMs: number): readonly CiRun[] {
  const byAttempt = new Map<number, ActionsJobInput[]>();
  for (const job of jobs) {
    const attempt = job.runAttempt ?? run.runAttempt;
    byAttempt.set(attempt, [...(byAttempt.get(attempt) ?? []), job]);
  }
  const built = [buildRun(run, byAttempt.get(run.runAttempt) ?? [], nowMs)];
  for (const [attempt, own] of byAttempt) {
    if (attempt === run.runAttempt) continue;
    const starts = own
      .flatMap(job => (job.startedAt === null ? [] : [Date.parse(job.startedAt)]))
      .filter(Number.isFinite);
    const began = starts.length === 0 ? null : new Date(Math.min(...starts)).toISOString();
    built.push(
      buildRun({ ...run, runAttempt: attempt, status: 'completed', conclusion: null, runStartedAt: began }, own, nowMs),
    );
  }
  return built;
}
