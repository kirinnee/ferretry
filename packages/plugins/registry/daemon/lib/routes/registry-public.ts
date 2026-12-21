import { CAPABILITIES, STEP_UP_ACTS, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ApiError, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import {
  RegistryVisibilityRequestSchema,
  PUBLIC_REGISTRY_RELAY_NOTICE,
} from '../../../contract/wire/registry-public.ts';
import { SharedRegistryIdSchema } from '../boundary.ts';
import { parseBody } from '../body.ts';
import { isAgentCaller, type ApiRoute, type RouteContext } from '../http.ts';
import type { ShareLinkTarget, MemberAuditSink } from '../registry-members/ports.ts';
import { memberFailure } from '../registry-members/shared-routes.ts';

const SHARING_USE = { capability: CAPABILITIES.sharing, axis: 'use' } as const;
function idOf(context: RouteContext): string {
  const id = SharedRegistryIdSchema.safeParse(decodeParameter(context.params.get('id') ?? ''));
  if (!id.success) throw new ApiError(404, 'there is no such registry', 'registry_unknown');
  return id.data;
}
export function registryPublicRoutes(deps: {
  registries: {
    publicRegistry(id: string): Promise<boolean>;
    setVisibility(id: string, visibility: 'public' | 'members'): Promise<unknown>;
  };
  target(): ShareLinkTarget;
  audit: MemberAuditSink;
}): readonly ApiRoute[] {
  return [
    {
      method: 'PUT',
      path: '/v1/registries/:id/visibility',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        if (isAgentCaller(context)) throw new ApiError(403, 'The owner changes public sharing.', 'forbidden');
        const registryId = idOf(context);
        const { visibility } = await parseBody(context.request, RegistryVisibilityRequestSchema);
        if (
          visibility === 'public' &&
          context.governance?.governed === true &&
          context.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry) !== true
        )
          return jsonResponse(
            {
              error: 'Making a registry public needs a fresh passkey confirmation.',
              code: STEP_UP_REQUIRED_CODE,
              demand: { ...SHARING_USE, act: STEP_UP_ACTS.publishRegistry },
            },
            403,
          );
        try {
          const value = await deps.registries.setVisibility(registryId, visibility);
          await deps.audit
            .record({
              event: 'registry.public.changed',
              actor: { kind: 'anonymous' },
              outcome: 'succeeded',
              subject: registryId,
              detail: { registryId, visibility },
            })
            .catch(() => undefined);
          return jsonResponse(value);
        } catch (error) {
          throw memberFailure(error);
        }
      },
    },
    {
      method: 'GET',
      path: '/v1/registries/:id/public-link',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        if (isAgentCaller(context)) throw new ApiError(403, 'The owner copies the public link.', 'forbidden');
        const registryId = idOf(context);
        if (!(await deps.registries.publicRegistry(registryId)))
          throw new ApiError(409, 'Make this registry public first.', 'registry_not_public');
        const target = deps.target();
        if (target.kind === 'unavailable') throw new ApiError(503, target.reason, 'share_link_unavailable');
        const link = new URL('/registry', target.appOrigin);
        link.hash = `v1;url=${encodeURIComponent(target.daemonUrl)};fp=${encodeURIComponent(target.daemonId)};registry=${encodeURIComponent(registryId)}`;
        return jsonResponse({ link: link.toString(), notice: PUBLIC_REGISTRY_RELAY_NOTICE });
      },
    },
  ];
}
