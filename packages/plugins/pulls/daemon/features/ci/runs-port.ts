import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  isUsableBranch,
  MAX_CI_CHECKS,
  newestPerCheck,
  PULLS_CODES,
  type CiRun,
  type CiRunsRead,
  type CiRunsTarget,
  type PullsApi,
} from '../../../contract/index.ts';
import type { GithubClient, ReadFailure } from '../../adapters/github/client.ts';
import { resolveRepo } from '../detail/resolve.ts';
import { CiReader, isIncomplete, type CiHead } from './reader.ts';

export interface CiRunsPortDeps {
  readonly github: Pick<GithubClient, 'get'>;
  readonly projects: Pick<ProjectsApi, 'find'>;
  readonly nowMs: () => number;
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const unknown = (why: string): CiRunsRead => ({ kind: 'unknown', why });

/** A failed read as one sentence: a pause says so (the budget is shared), anything else says GitHub did not answer. */
const failed = (what: string, failure: ReadFailure): CiRunsRead =>
  unknown(
    isIncomplete(failure)
      ? `the ${what} was not read whole: ${failure.message}`
      : failure.code === PULLS_CODES.paused
        ? 'polling is paused to stay inside GitHub’s limit'
        : failure.code === PULLS_CODES.notFound
          ? `GitHub has no ${what}`
          : `GitHub did not answer the ${what} read`,
  );

/** Whether a run has a check that began: a job that started, or a check run of another CI that did (a queued run with no job has not). */
const anyStarted = (run: CiRun): boolean =>
  run.jobs.length === 0
    ? run.trigger === 'check' && run.start !== undefined
    : run.jobs.some(job => job.start !== undefined);

/** What the target names, or a sentence when it names nothing usable. */
function aim(target: CiRunsTarget): { pr: number } | { branch: string } | { sha: string } | string {
  if ('pr' in target)
    return Number.isSafeInteger(target.pr) && target.pr > 0 ? { pr: target.pr } : 'that is not a pull request number';
  if ('branch' in target)
    return isUsableBranch(target.branch) ? { branch: target.branch } : 'that is not a usable branch name';
  const sha = target.sha.toLowerCase();
  return SHA.test(sha) ? { sha } : 'that commit is not a full commit id';
}

/**
 * Warden's CI-wait read for another plugin: the newest run of every check on a head, with its times (the contract's names are
 * `read`/`checks`/`runMs` and `unknown`/`why`). It reads through the same {@link CiReader} as the runs route (the head, the
 * commit's runs and their jobs), in its COMPLETE mode, so it asks GitHub no new kind of call and starts no poller. Never
 * throws: a target, project, repository or account that cannot be resolved, a read that did not answer, and one that
 * answered less than the whole (a list without its total, an entry it cannot read, a page or limit that cut it) are `unknown`.
 */
export const ciRunsPort = (deps: CiRunsPortDeps): Pick<PullsApi, 'ciRuns'> => {
  const reader = new CiReader(deps.github, deps.nowMs, { complete: true });
  return {
    ciRuns: async (projectId, repo, target) => {
      try {
        const wanted = aim(target);
        if (typeof wanted === 'string') return unknown(wanted);
        const resolved = await resolveRepo(deps.projects, projectId, repo);
        if (!resolved.ok) return unknown('that project, repository or account cannot be resolved');
        const scope = { project: resolved.project.id, account: resolved.account, repo: resolved.repo };
        let head: CiHead = { sha: '' };
        if ('sha' in wanted) head = { sha: wanted.sha };
        else {
          const found = await reader.head(scope, wanted);
          if (!found.ok) return failed('head commit', found.error);
          head = found.value;
        }
        const runs = await reader.runs(scope, head.sha);
        if (!runs.ok) return failed('run list', runs.error);
        const checks = newestPerCheck(runs.value, deps.nowMs());
        if (checks.length > MAX_CI_CHECKS)
          return unknown(`the head has more than ${MAX_CI_CHECKS} checks, more than this reads`);
        const pull =
          head.mergeState === undefined
            ? {}
            : {
                pull: {
                  mergeState: head.mergeState,
                  ...(head.base === undefined ? {} : { base: head.base }),
                  started: runs.value.some(anyStarted),
                },
              };
        return { kind: 'read', sha: head.sha, checks, ...pull };
      } catch {
        return unknown('the CI read failed');
      }
    },
  };
};
