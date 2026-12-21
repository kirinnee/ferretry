import { jsonResponse, type ApiRoute } from '@ferretry/kernel/contract';
import { USE, SKIP_UNRECORDED, GUARD_NONE } from '../../../contract/policy.ts';
import {
  RegistryPublicInstallPreviewRequestSchema,
  RegistryPublicOpenRequestSchema,
  type RegistryInstallScope,
} from '../boundary.ts';
import { parseBody } from '../body.ts';
import { callerOf, refuse } from './registry-installs.ts';
import type { RegistryInstallService } from '../registry-installs/service.ts';

export function publicInstallRoutes(
  service: Pick<RegistryInstallService, 'previewPublic' | 'openPublic'>,
): readonly ApiRoute[] {
  const handler =
    (scope: RegistryInstallScope): ApiRoute['handle'] =>
    async context => {
      const request = await parseBody(context.request, RegistryPublicInstallPreviewRequestSchema, { maxBytes: 16_384 });
      return jsonResponse(await service.previewPublic(scope, request, callerOf(context)).catch(refuse));
    };
  return [
    {
      method: 'POST',
      path: '/v1/registry/public/open',
      minimum: 'operator',
      caller: 'any',
      capability: USE.fleet,
      noStore: true,
      audit: SKIP_UNRECORDED,
      guard: GUARD_NONE,
      handle: async context => {
        const body = await parseBody(context.request, RegistryPublicOpenRequestSchema, { maxBytes: 16_384 });
        return jsonResponse(await service.openPublic(body.public).catch(refuse));
      },
    },
    {
      method: 'POST',
      path: '/v1/registry-installs/machine/public-preview',
      minimum: 'operator',
      caller: 'any',
      capability: USE.fleet,
      noStore: true,
      audit: SKIP_UNRECORDED,
      guard: GUARD_NONE,
      handle: handler('machine'),
    },
    {
      method: 'POST',
      path: '/v1/registry-installs/project/public-preview',
      minimum: 'operator',
      caller: 'any',
      capability: USE.filesystem,
      noStore: true,
      audit: SKIP_UNRECORDED,
      guard: GUARD_NONE,
      handle: handler('project'),
    },
    {
      method: 'POST',
      path: '/v1/registry-installs/runtime/public-preview',
      minimum: 'operator',
      caller: 'any',
      capability: USE.fleet,
      noStore: true,
      audit: SKIP_UNRECORDED,
      guard: GUARD_NONE,
      handle: handler('runtime'),
    },
  ];
}
