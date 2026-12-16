import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { PullsApi } from '../../../contract/index.ts';
import type { GithubClient } from '../../adapters/github/client.ts';
import { resolveRepo } from '../detail/resolve.ts';
import { readChecksOn } from './checks-on.ts';
import { readRequiredChecks } from './required.ts';

export interface ChecksPortDeps {
  readonly github: Pick<GithubClient, 'get'>;
  readonly projects: Pick<ProjectsApi, 'find'>;
}

const SHA = /^[0-9a-f]{7,64}$/u;

/**
 * The round judge's two reads for another plugin. Neither throws: a project, repository or account that cannot be
 * resolved, a commit or branch that is not usable and a read that did not answer all give `[]`, which the judge reads
 * as "no required check" (it refuses) and "no check reported" (it never passes).
 */
export const checksPort = (deps: ChecksPortDeps): Pick<PullsApi, 'checksOn' | 'requiredChecks'> => ({
  checksOn: async (projectId, repo, sha) => {
    const wanted = sha.toLowerCase();
    if (!SHA.test(wanted)) return [];
    const resolved = await resolveRepo(deps.projects, projectId, repo).catch(() => undefined);
    if (resolved === undefined || !resolved.ok) return [];
    const scope = { project: resolved.project.id, account: resolved.account, repo: resolved.repo };
    const read = await readChecksOn(deps.github, scope, wanted).catch(() => undefined);
    return read?.ok === true ? read.value : [];
  },
  requiredChecks: async (projectId, repo, branch) => {
    const resolved = await resolveRepo(deps.projects, projectId, repo).catch(() => undefined);
    if (resolved === undefined || !resolved.ok) return [];
    const scope = { project: resolved.project.id, account: resolved.account, repo: resolved.repo };
    return await readRequiredChecks(deps.github, scope, branch).catch(() => []);
  },
});
