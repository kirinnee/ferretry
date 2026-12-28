import { ApiError } from '@ferretry/kernel/contract';
import type { Redaction } from '@ferretry/kernel/contract';
import type { EndpointHandler } from '@ferretry/kernel/manifest';
import { GIT_ACCOUNT_CODES } from '@ferretry/plugin-git-accounts/contract';
import {
  type CiEndpoints,
  type CiJobLog,
  JOB_LOG_MAX_BYTES,
  JOB_LOG_NAME_MAX,
  JOB_LOG_STEP_MAX,
  PULLS_CODES,
} from '../../../contract/index.ts';
import type { CiScope } from './reader.ts';
import { failWith, onlyParameters, positiveInt, scopeOf, type CiRouteDeps } from './routes.ts';
import { splitJobLog } from './log-parse.ts';

/** A finished job's log never changes, so it is kept in memory (never on disk: it is private code output). */
const MAX_ENTRIES = 24;
const MAX_CHARS = 16 * 1024 * 1024;

/** Finished jobs' logs by job, newest used last. Cleared when a project or an account goes away. */
export class JobLogCache {
  readonly #entries = new Map<string, { log: CiJobLog; size: number }>();
  #size = 0;
  #generation = 0;

  /**
   * Counts every clearing. A read takes it BEFORE its first await and gives it back with its answer: an answer read
   * across a clearing (an account removed, maybe reconnected under the same id) is neither kept nor served.
   */
  get generation(): number {
    return this.#generation;
  }

  get(key: string): CiJobLog | undefined {
    const found = this.#entries.get(key);
    if (found === undefined) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, found);
    return found.log;
  }

  put(key: string, log: CiJobLog, generation: number): void {
    if (generation !== this.#generation) return;
    const size = log.steps.reduce((sum, step) => sum + step.text.length, 0);
    if (size > MAX_CHARS) return;
    this.#drop(key);
    this.#entries.set(key, { log, size });
    this.#size += size;
    while (this.#entries.size > MAX_ENTRIES || this.#size > MAX_CHARS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#drop(oldest);
    }
  }

  clear(): void {
    this.#generation += 1;
    this.#entries.clear();
    this.#size = 0;
  }

  #drop(key: string): void {
    const found = this.#entries.get(key);
    if (found === undefined) return;
    this.#size -= found.size;
    this.#entries.delete(key);
  }
}

/**
 * The log as it leaves this machine: every value the machine keeps secret is a mark in it. The log in memory stays as GitHub gave it, so a
 * secret saved after it was read is hidden too. A masker that cannot answer refuses the log (fail closed).
 */
async function masked(log: CiJobLog, redaction: Pick<Redaction, 'read'>): Promise<CiJobLog> {
  return await redaction.read(async scope => {
    const mask = async (text: string): Promise<string> =>
      scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);
    const steps: CiJobLog['steps'] = [];
    // A mark can be longer than what it hides: the end is kept, as of every long log. A step without a name is called by its command.
    for (const step of log.steps)
      steps.push({
        ...step,
        name: (await mask(step.name)).slice(0, JOB_LOG_NAME_MAX),
        text: (await mask(step.text)).slice(-JOB_LOG_STEP_MAX),
      });
    return { ...log, steps };
  });
}

/** What GitHub refused, and what gives it: a log needs more than being able to see that the job failed. */
async function refusedLog(deps: CiRouteDeps, scope: CiScope): Promise<string> {
  const login = (await deps.accounts.list()).find(account => account.id === scope.account)?.login;
  const who = login === undefined ? 'the connected account' : `@${login}`;
  return (
    `GitHub does not let ${who} read this log. It needs the “repo” permission and read access to ${scope.repo.owner}/${scope.repo.name}; ` +
    'an organization may have to approve Ferretry too. Connect the account again in Settings › GitHub accounts.'
  );
}

/**
 * `GET /v1/pulls/:project/:repo/jobs/:jobId/log`: one job's log as steps, the failed ones marked. The job is read first
 * (its steps and times place the log's lines); then the log itself through the account seam, which keeps the token off
 * the blob host. A job that has finished is kept in memory; one still running is read again every time.
 */
export const jobLogHandler =
  (deps: CiRouteDeps, cache: JobLogCache): EndpointHandler<typeof CiEndpoints.jobLog> =>
  async ({ call, params }) => {
    onlyParameters(call.request, []);
    const generation = cache.generation;
    const jobId = positiveInt(params.jobId, 'the job id');
    const scope = await scopeOf(deps, params);
    const key = `${scope.project}|${scope.account}|${scope.repo.owner}/${scope.repo.name}|${jobId}`;
    const kept = cache.get(key);
    if (kept !== undefined) return await masked(kept, deps.redaction);
    const job = await deps.reader.job(scope, jobId);
    if (!job.ok) return failWith(job.error);
    let fetched: Awaited<ReturnType<CiRouteDeps['accounts']['jobLog']>>;
    try {
      fetched = await deps.accounts.jobLog(
        scope.account,
        { owner: scope.repo.owner, repo: scope.repo.name, jobId },
        { maxBytes: JOB_LOG_MAX_BYTES },
      );
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === GIT_ACCOUNT_CODES.unknownAccount)
        throw new ApiError(409, 'the GitHub account linked to this project is gone', PULLS_CODES.noAccount);
      if (error.status === 404) throw new ApiError(404, error.message, PULLS_CODES.notFound);
      if (error.status === 403) throw new ApiError(502, await refusedLog(deps, scope), PULLS_CODES.denied);
      throw new ApiError(502, error.message, PULLS_CODES.github);
    }
    if (cache.generation !== generation)
      throw new ApiError(
        409,
        'the GitHub account changed while the log was being read; open it again',
        PULLS_CODES.noAccount,
      );
    const failedJob =
      job.value.conclusion !== null && job.value.conclusion !== 'success' && job.value.conclusion !== 'skipped';
    const log: CiJobLog = {
      jobId,
      steps: splitJobLog(fetched.text, job.value.steps, failedJob),
      truncated: fetched.truncated,
      endMissing: fetched.endMissing,
      totalBytes: fetched.totalBytes,
    };
    if (job.value.status === 'completed') cache.put(key, log, generation);
    return await masked(log, deps.redaction);
  };
