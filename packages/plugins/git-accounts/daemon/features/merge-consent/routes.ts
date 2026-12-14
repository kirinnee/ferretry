import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { GIT_ACCOUNT_CODES, type GitAccountId, MergeConsentStatusSchema } from '../../../contract/index.ts';
import type { MergeConsent } from './resolver.ts';

const GITHUB_REPO = /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/u;

export interface MergeConsentRouteDeps {
  readonly consent: Pick<MergeConsent, 'status'>;
  readonly find: (id: string) => Promise<ProjectInfo | undefined>;
  readonly accountExists: (id: string) => Promise<boolean>;
}

/** `GET /v1/git-accounts/merge-consent/:project`: whether ferrets may merge there, and where that was written. Raises nothing. */
export function mergeConsentRoutes(deps: MergeConsentRouteDeps) {
  return {
    'GET /v1/git-accounts/merge-consent/:project': async (call: CallContext) => {
      const project = await deps.find(decodeParameter(call.params.get('project') ?? '') ?? '');
      if (project === undefined) throw new ApiError(404, 'no such project', GIT_ACCOUNT_CODES.invalidRequest);
      const repos: { repo: string; account: GitAccountId | undefined }[] = [];
      const seen = new Set<string>();
      for (const entry of project.repos ?? []) {
        const match = entry.remote === undefined ? null : GITHUB_REPO.exec(entry.remote);
        if (match === null || match === undefined) continue;
        const repo = `${match[1] as string}/${match[2] as string}`;
        if (seen.has(repo)) continue;
        seen.add(repo);
        const named = entry.account ?? project.accounts?.[0];
        repos.push({
          repo,
          account: named !== undefined && (await deps.accountExists(named)) ? (named as GitAccountId) : undefined,
        });
      }
      return jsonResponse(MergeConsentStatusSchema.parse(await deps.consent.status(project.id, repos)));
    },
  } satisfies Record<string, RouteHandler>;
}
