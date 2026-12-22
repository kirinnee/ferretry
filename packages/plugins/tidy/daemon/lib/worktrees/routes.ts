import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { type EndpointHandler, serveEndpoints } from '@ferretry/kernel/manifest';
import { ferretOf } from '@ferretry/core-gate/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { ProjectIdSchema } from '@ferretry/plugin-projects/contract';
import { TidyWorktreeEndpoints } from '../../../contract/index.ts';
import type { TidyWorktreesService } from './service.ts';

export function worktreeRoutes(service: TidyWorktreesService, ferrets: Pick<FerretsApi, 'get'>) {
  /** The table decoded the path; the plugin's own schema says whether it names a project. */
  const project = (name: string) => {
    const parsed = ProjectIdSchema.safeParse(name);
    if (!parsed.success) throw new ApiError(400, 'A registered project id is required', 'invalid_project_id');
    return parsed.data;
  };
  const callerCwd = async (call: CallContext, declared?: string) => {
    const own = ferretOf(call);
    if (own === undefined) return declared;
    const ferret = await ferrets.get(own);
    if (ferret === undefined) throw new ApiError(503, 'The caller folder could not be determined', 'unavailable');
    return ferret.folder;
  };
  const remove: EndpointHandler<typeof TidyWorktreeEndpoints.remove> = async ({ call, params, body }) => {
    const id = project(params.project);
    const cwd = await callerCwd(call, body.currentWorkingDirectory);
    return await service.remove(id, body.worktrees, cwd);
  };
  return serveEndpoints(TidyWorktreeEndpoints, {
    list: async ({ call, params }) => {
      if (call.request.query.size !== 0)
        throw new ApiError(400, 'This route takes no query parameters', 'unknown_parameter');
      return await service.list(project(params.project), await callerCwd(call));
    },
    remove,
    cleanMerged: remove,
  });
}
