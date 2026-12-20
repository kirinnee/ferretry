import { ApiError, jsonResponse } from '@ferretry/kernel/contract';
import type { ApiRoute } from '../../lib/http.ts';
import { USE } from '../../../contract/policy.ts';
import {
  GitHubResolveRequestSchema,
  GitHubListRequestSchema,
  GitHubReadRequestSchema,
} from '../../../contract/github.ts';
import { GitHubIntakeError } from '../../lib/share/github-shapes.ts';
import type { GitHubIntake } from '../../lib/share/github.ts';
import { parseBody } from '../../lib/body.ts';

export function githubRoutes(service: GitHubIntake): readonly ApiRoute[] {
  const answer = async (work: () => Promise<unknown>) => {
    try {
      return jsonResponse(await work());
    } catch (error) {
      if (error instanceof GitHubIntakeError)
        return jsonResponse(
          {
            error: error.message,
            code: error.code,
            ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
          },
          error.status,
        );
      if (error instanceof Error && error.name === 'ZodError')
        throw new ApiError(
          422,
          'This GitHub folder is not a supported, safe text item. Nothing was written.',
          'github_item_invalid',
        );
      throw error;
    }
  };
  return [
    {
      method: 'POST',
      path: '/v1/registry/github/resolve',
      minimum: 'operator',
      caller: 'any',
      capability: USE.fleet,
      noStore: true,
      handle: async context => {
        const request = await parseBody(context.request, GitHubResolveRequestSchema, { maxBytes: 2048 });
        return await answer(() => service.resolve(request.repository, request.ref));
      },
    },
    {
      method: 'POST',
      path: '/v1/registry/github/list',
      minimum: 'operator',
      caller: 'any',
      capability: USE.fleet,
      noStore: true,
      handle: async context => {
        const request = await parseBody(context.request, GitHubListRequestSchema, { maxBytes: 2048 });
        return await answer(() => service.list(request));
      },
    },
    {
      method: 'POST',
      path: '/v1/registry/github/read',
      minimum: 'operator',
      caller: 'any',
      capability: USE.fleet,
      noStore: true,
      handle: async context => {
        const request = await parseBody(context.request, GitHubReadRequestSchema, { maxBytes: 4096 });
        return await answer(() => service.read(request));
      },
    },
  ];
}
