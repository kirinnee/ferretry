import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import { ApiError, jsonResponse } from '@ferretry/kernel/contract';
import { RegistryRunRequestSchema, RegistryRunResultSchema } from '../../../contract/registry-run.ts';
import { parseBody } from '../../lib/http/body.ts';
import type { MountedRoute } from '../../lib/http/routes.ts';
import type { RegistryRunService } from './lib/service.ts';

/** This route returns masked execution results only. There is no credential-delivery route. */
export function registryRunRoutes(service: RegistryRunService): readonly MountedRoute[] {
  return [
    {
      method: 'POST',
      path: '/v1/account-run',
      handle: async context => {
        const ferret = isFerretCall(context) ? ferretOf(context) : undefined;
        if (ferret === undefined) throw new ApiError(403, 'only a ferret runs npm with an account', 'ferret_only');
        const request = await parseBody(context.request, RegistryRunRequestSchema);
        return jsonResponse(RegistryRunResultSchema.parse(await service.run(ferret, request)));
      },
    },
  ];
}
