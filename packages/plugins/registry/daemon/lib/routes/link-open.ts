/** Intake and resume are reads: no fragment or fetch credential enters these routes or their audit records. */
import { jsonResponse, type ApiRoute } from '@ferretry/kernel/contract';
import { USE, CONFIGURE, SKIP_UNRECORDED, GUARD_NONE } from '../../../contract/policy.ts';
import {
  RegistryLinkOpenRequestSchema,
  RegistryLinkReadySchema,
  RegistryLinkResumeRequestSchema,
  RegistryLinkInstallPreviewRequestSchema,
  REGISTRY_INSTALL_PREVIEW_MAX_BODY_BYTES,
  type RegistryInstallScope,
} from '../boundary.ts';
import { parseBody } from '../body.ts';
import { callerOf, refuse } from './registry-installs.ts';
import type { RegistryInstallService } from '../registry-installs/service.ts';

export function linkOpenRoutes(
  service: Pick<RegistryInstallService, 'openLink' | 'resumeLink' | 'previewLink'>,
): readonly ApiRoute[] {
  const read = {
    minimum: 'operator',
    caller: 'person',
    noStore: true,
    audit: SKIP_UNRECORDED,
    guard: GUARD_NONE,
  } as const;
  const preview =
    (scope: RegistryInstallScope): ApiRoute['handle'] =>
    async context => {
      const body = await parseBody(context.request, RegistryLinkInstallPreviewRequestSchema, { maxBytes: 16_384 });
      return jsonResponse(await service.previewLink(scope, body, callerOf(context)).catch(refuse));
    };
  return [
    {
      ...read,
      method: 'GET',
      path: '/v1/registry/links/ready',
      handle: async context =>
        jsonResponse(
          RegistryLinkReadySchema.parse({
            ready: true,
            scopes: (['machine', 'project', 'runtime'] as const).filter(
              scope =>
                context.governance?.decide(scope === 'project' ? CONFIGURE.filesystem : CONFIGURE.fleet).allowed ===
                true,
            ),
          }),
        ),
    },
    {
      ...read,
      method: 'POST',
      path: '/v1/registry/links/open',
      handle: async context => {
        const body = await parseBody(context.request, RegistryLinkOpenRequestSchema, {
          maxBytes: REGISTRY_INSTALL_PREVIEW_MAX_BODY_BYTES,
        });
        return jsonResponse(await service.openLink(body, callerOf(context)).catch(refuse));
      },
    },
    {
      ...read,
      method: 'POST',
      path: '/v1/registry/links/resume',
      handle: async context => {
        const body = await parseBody(context.request, RegistryLinkResumeRequestSchema, { maxBytes: 1024 });
        return jsonResponse(await service.resumeLink(body.openedId, callerOf(context)).catch(refuse));
      },
    },
    {
      ...read,
      method: 'POST',
      path: '/v1/registry-installs/machine/link-preview',
      capability: USE.fleet,
      handle: preview('machine'),
    },
    {
      ...read,
      method: 'POST',
      path: '/v1/registry-installs/project/link-preview',
      capability: USE.filesystem,
      handle: preview('project'),
    },
    {
      ...read,
      method: 'POST',
      path: '/v1/registry-installs/runtime/link-preview',
      capability: USE.fleet,
      handle: preview('runtime'),
    },
  ];
}
