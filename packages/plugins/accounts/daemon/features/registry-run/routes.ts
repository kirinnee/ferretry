import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import { ApiError, jsonResponse } from '@ferretry/kernel/contract';
import {
  RegistryCredentialRequestSchema,
  RegistryCredentialSchema,
  RegistryRunRequestSchema,
  RegistryRunResultSchema,
} from '../../../contract/registry-run.ts';
import { parseBody } from '../../lib/http/body.ts';
import type { MountedRoute } from '../../lib/http/routes.ts';
import type { RegistryRunService } from './lib/service.ts';

/**
 * The two routes of `fy account run` (W3-3a). `run` is a FERRET's call (a caller with no ferret is refused: the owner's
 * shell has its own npm and docker). `registry-credential` is the docker helper's: the one-run nonce is its credential,
 * so a call without a live nonce for that registry answers the same refusal whoever makes it.
 */
export function registryRunRoutes(service: RegistryRunService): readonly MountedRoute[] {
  return [
    {
      method: 'POST',
      path: '/v1/account-run',
      handle: async context => {
        const ferret = isFerretCall(context) ? ferretOf(context) : undefined;
        if (ferret === undefined)
          throw new ApiError(403, 'only a ferret runs npm or docker with an account', 'ferret_only');
        const request = await parseBody(context.request, RegistryRunRequestSchema);
        return jsonResponse(RegistryRunResultSchema.parse(await service.run(ferret, request)));
      },
    },
    {
      method: 'POST',
      path: '/v1/account-run/credential',
      handle: async context => {
        const request = await parseBody(context.request, RegistryCredentialRequestSchema);
        const credential = await service.credential(request.nonce, request.serverUrl);
        if (credential === undefined)
          throw new ApiError(403, 'no registry login is available for this call', 'no_credential');
        return jsonResponse(RegistryCredentialSchema.parse(credential));
      },
    },
  ];
}
