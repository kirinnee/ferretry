import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import {
  isUsableBranch,
  newestPerCheck,
  PULLS_CODES,
  type CiRunsRead,
  type CiRunsTarget,
  type PullsApi,
} from '../../../contract/index.ts';
import type { GithubClient, ReadFailure } from '../../adapters/github/client.ts';
import { resolveRepo } from '../detail/resolve.ts';
import { CiReader } from './reader.ts';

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
    failure.code === PULLS_CODES.paused
      ? 'polling is paused to stay inside GitHub’s limit'
      : failure.code === PULLS_CODES.notFound
        ? `GitHub has no ${what}`
        : `GitHub did not answer the ${what} read`,
  );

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
 * Warden's CI-wait read for another plugin: the newest run of every check on a head, with its times. It reads through the
 * same {@link CiReader} as the runs route (the head, the commit's runs and their jobs), so it asks GitHub nothing new and
 * starts no poller. Never throws: a target, project, repository or account that cannot be resolved, and a read that did
 * not answer, are `unknown`.
 */
export const ciRunsPort = (deps: CiRunsPortDeps): Pick<PullsApi, 'ciRuns'> => {
  const reader = new CiReader(deps.github, deps.nowMs);
  return {
    ciRuns: async (projectId, repo, target) => {
      try {
        const wanted = aim(target);
        if (typeof wanted === 'string') return unknown(wanted);
        const resolved = await resolveRepo(deps.projects, projectId, repo);
        if (!resolved.ok) return unknown('that project, repository or account cannot be resolved');
        const scope = { project: resolved.project.id, account: resolved.account, repo: resolved.repo };
        let sha: string;
        if ('sha' in wanted) sha = wanted.sha;
        else {
          const head = await reader.headSha(scope, wanted);
          if (!head.ok) return failed('head commit', head.error);
          sha = head.value;
        }
        const runs = await reader.runs(scope, sha);
        if (!runs.ok) return failed('run list', runs.error);
        return { kind: 'read', sha, checks: newestPerCheck(runs.value, deps.nowMs()) };
      } catch {
        return unknown('the CI read failed');
      }
    },
  };
};
