import { ApiError } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  GIT_ACCOUNT_CODES,
  type GitAccountId,
  GitMergeConsentEndpoints,
  MAX_MERGE_CONSENT_REPOS,
} from '../../../contract/index.ts';
import type { MergeConsent } from './resolver.ts';

const GITHUB_REPO = /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/u;

export interface MergeConsentRouteDeps {
  readonly consent: Pick<MergeConsent, 'status'>;
  readonly find: (id: string) => Promise<ProjectInfo | undefined>;
  readonly accountExists: (id: string) => Promise<boolean>;
}

/**
 * The GitHub repositories of a project that one answer reads: each once, the first {@link MAX_MERGE_CONSENT_REPOS}, and how many
 * came after. Past the cut a repository is counted, never read (with the setting Ask me each read is 3 to 4 questions).
 */
export async function consentTargets(
  project: ProjectInfo,
  accountExists: (id: string) => Promise<boolean>,
): Promise<{ readonly repos: { repo: string; account: GitAccountId | undefined }[]; readonly notListed: number }> {
  const repos: { repo: string; account: GitAccountId | undefined }[] = [];
  const seen = new Set<string>();
  let notListed = 0;
  for (const entry of project.repos ?? []) {
    const match = entry.remote === undefined ? null : GITHUB_REPO.exec(entry.remote);
    if (match === null || match === undefined) continue;
    const repo = `${match[1] as string}/${match[2] as string}`;
    if (seen.has(repo)) continue;
    seen.add(repo);
    if (repos.length >= MAX_MERGE_CONSENT_REPOS) {
      notListed += 1;
      continue;
    }
    const named = entry.account ?? project.accounts?.[0];
    repos.push({
      repo,
      account: named !== undefined && (await accountExists(named)) ? (named as GitAccountId) : undefined,
    });
  }
  return { repos, notListed };
}

/** `GET /v1/git-accounts/merge-consent/:project`: whether ferrets may merge there, and where that was written. Raises nothing. */
export function mergeConsentRoutes(deps: MergeConsentRouteDeps) {
  return serveEndpoints(GitMergeConsentEndpoints, {
    consent: async ({ params }) => {
      const project = await deps.find(params.project);
      if (project === undefined) throw new ApiError(404, 'no such project', GIT_ACCOUNT_CODES.invalidRequest);
      const { repos, notListed } = await consentTargets(project, deps.accountExists);
      const status = await deps.consent.status(project.id, repos);
      return notListed === 0 ? status : { ...status, notListed };
    },
  });
}
