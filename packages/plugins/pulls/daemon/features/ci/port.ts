import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { ChecksRead, PullsApi, RequiredChecks } from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { resolveRepo } from '../detail/resolve.ts';
import { readChecksOn } from './checks-on.ts';
import { readRequiredChecks } from './required.ts';

export interface ChecksPortDeps {
  readonly github: Pick<GithubClient, 'get'>;
  readonly projects: Pick<ProjectsApi, 'find'>;
}

const CANNOT_RESOLVE: RequiredChecks = {
  kind: 'unknown',
  why: 'that project, repository or account cannot be resolved',
};
const CANNOT_READ: RequiredChecks = { kind: 'unknown', why: 'the branch protection read failed' };
const CHECKS_CANNOT_RESOLVE: ChecksRead = {
  kind: 'unknown',
  why: 'that project, repository or account cannot be resolved',
};
const CHECKS_BAD_SHA: ChecksRead = { kind: 'unknown', why: 'that commit is not a full commit id' };
const CHECKS_CANNOT_READ: ChecksRead = { kind: 'unknown', why: 'the checks read failed' };
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/**
 * The round judge's two reads for another plugin. Neither throws: a project, repository or account that cannot be
 * resolved, a commit that is not usable and a read that did not answer (or did not answer completely) give
 * `{kind:'unknown'}` for both (the judge does not judge on it).
 */
export const checksPort = (deps: ChecksPortDeps): Pick<PullsApi, 'checksOn' | 'requiredChecks'> => ({
  checksOn: async (projectId, repo, sha) => {
    const wanted = sha.toLowerCase();
    if (!SHA.test(wanted)) return CHECKS_BAD_SHA;
    const resolved = await resolveRepo(deps.projects, projectId, repo).catch(() => undefined);
    if (resolved === undefined || !resolved.ok) return CHECKS_CANNOT_RESOLVE;
    const scope = { project: resolved.project.id, account: resolved.account, repo: resolved.repo };
    return await readChecksOn(deps.github, scope, wanted).catch((): ChecksRead => CHECKS_CANNOT_READ);
  },
  requiredChecks: async (projectId, repo, branch) => {
    const resolved = await resolveRepo(deps.projects, projectId, repo).catch(() => undefined);
    if (resolved === undefined || !resolved.ok) return CANNOT_RESOLVE;
    const scope = { project: resolved.project.id, account: resolved.account, repo: resolved.repo };
    return await readRequiredChecks(deps.github, scope, branch).catch((): RequiredChecks => CANNOT_READ);
  },
});
