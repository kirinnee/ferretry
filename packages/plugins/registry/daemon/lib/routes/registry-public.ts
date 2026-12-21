import { CAPABILITIES, STEP_UP_ACTS, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ApiError, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import {
  RegistryVisibilityRequestSchema,
  PUBLIC_REGISTRY_RELAY_NOTICE,
} from '../../../contract/wire/registry-public.ts';
import { SharedRegistryIdSchema } from '../boundary.ts';
import { parseBody } from '../body.ts';
import { isAgentCaller, type ApiRoute, type RouteContext } from '../http.ts';
import type { ShareLinkTarget } from '../registry-members/ports.ts';
import { memberFailure } from '../registry-members/shared-routes.ts';

const SHARING_USE = { capability: CAPABILITIES.sharing, axis: 'use' } as const;
/** Making a registry public, or private again, is the owner's setting: `sharing.configure`, not only `sharing.use`. */
const SHARING_CONFIGURE = { capability: CAPABILITIES.sharing, axis: 'configure' } as const;
/** Said to anyone refused: the CLI repeats it, so a person at a terminal learns where the passkey lives. */
export const PUBLISH_NEEDS_PASSKEY =
  'Making a registry public needs a fresh passkey confirmation. Do it from the app: Registries › the registry › Public.';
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
}): readonly ApiRoute[] {
  return [
    {
      method: 'PUT',
      path: '/v1/registries/:id/visibility',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_CONFIGURE,
      noStore: true,
      handle: async context => {
        if (isAgentCaller(context)) throw new ApiError(403, 'The owner changes public sharing.', 'forbidden');
        const registryId = idOf(context);
        const { visibility } = await parseBody(context.request, RegistryVisibilityRequestSchema);
        // Publishing outlasts any one login, so it ALWAYS takes the one-use `publish-registry` passkey proof, whoever
        // arrives and however: there is no `governed === false` bypass. The host's admin token holds no device and so
        // can never hold the proof — it is refused, and says to do this from the app. Going private again narrows
        // access and asks for nothing.
        if (visibility === 'public' && context.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry) !== true)
          return jsonResponse(
            {
              error: PUBLISH_NEEDS_PASSKEY,
              code: STEP_UP_REQUIRED_CODE,
              demand: { ...SHARING_CONFIGURE, act: STEP_UP_ACTS.publishRegistry },
            },
            403,
          );
        try {
          // The kernel records the change after this handler answers, naming the device or host that made it.
          const value = await deps.registries.setVisibility(registryId, visibility);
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
