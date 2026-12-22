import {
  ApiError,
  conditionalTag,
  decodeParameter,
  jsonResponse,
  type ApiRequest,
  type ApiResponse,
  type RouteParameters,
  type RoutePattern,
} from '@ferretry/kernel/contract';
import { SharedRegistryItemIdSchema } from '../boundary.ts';
import type { SharedRegistryService } from '../shared-registries/service.ts';
import { PublicReadBusy, RegistryRefusal } from '../shared-registries/refusal.ts';
import { memberFailure } from '../registry-members/shared-routes.ts';
import { guestSourceOf, type GuestBudget } from './budget.ts';

/** The most one answer to a guest may carry: an item is at most 2 MiB, and this leaves room for its envelope. */
const MAX_GUEST_RESPONSE_BYTES = 4 * 1024 * 1024;

interface GuestContext {
  readonly holder: string;
  readonly session: string;
  readonly request: ApiRequest;
  readonly params: RouteParameters;
}
interface GuestRoute extends RoutePattern {
  handle(context: GuestContext): Promise<ApiResponse>;
}

export function publicGuestRoutes(deps: {
  registries: Pick<
    SharedRegistryService,
    | 'publicRegistry'
    | 'publicManifest'
    | 'publicManifestRevision'
    | 'publicVersionsRevision'
    | 'publicVersions'
    | 'publicItem'
  >;
  budget: GuestBudget;
  now(): number;
}): readonly GuestRoute[] {
  const itemOf = (context: GuestContext) => {
    const item = SharedRegistryItemIdSchema.safeParse(decodeParameter(context.params.get('itemId') ?? ''));
    if (!item.success) throw new ApiError(404, 'this registry does not offer that', 'item_unknown');
    return item.data;
  };
  const tagged = (request: ApiRequest, revision: number, value: unknown) => {
    const { etag, held } = conditionalTag(request, `"${String(revision)}"`);
    return held ? { status: 304, headers: new Map([['etag', etag]]), body: '' } : jsonResponse(value, 200, { etag });
  };
  const route = (
    path: string,
    read: (context: GuestContext, registryId: string) => Promise<ApiResponse>,
  ): GuestRoute => ({
    method: 'GET',
    path,
    handle: async context => {
      const registryId = decodeParameter(context.params.get('registryId') ?? '');
      // Cheap checks first: a name that is not this guest's own registry, then the budget, and only then any work
      // on the registry file. A stranger past its budget costs a counter and nothing else.
      if (registryId === undefined || context.holder !== `guest:${registryId}`)
        throw new ApiError(404, 'there is no such registry', 'registry_unknown');
      const source = guestSourceOf(context.request);
      if (!deps.budget.take(registryId, source, deps.now()))
        throw new ApiError(429, 'Too many requests from here. Try again in a minute.', 'guest_rate_limited');
      if (!(await deps.registries.publicRegistry(registryId)))
        throw new ApiError(404, 'there is no such registry', 'registry_unknown');
      try {
        const response = await read(context, registryId);
        // ENCODED bytes, not UTF-16 units: a body of multi-byte text is longer on the wire than its `length`.
        const sent = new TextEncoder().encode(response.body).byteLength + (response.bytes?.byteLength ?? 0);
        if (sent > MAX_GUEST_RESPONSE_BYTES)
          throw new ApiError(413, 'That answer is larger than a public guest may be sent.', 'guest_response_too_large');
        // Checked and spent in one step once the size is known, BEFORE the payload leaves: an answer that would take the
        // source or the registry past its byte allowance is refused with the same over-budget reply.
        if (!deps.budget.debit(registryId, source, sent, deps.now()))
          throw new ApiError(429, 'Too many requests from here. Try again in a minute.', 'guest_rate_limited');
        return response;
      } catch (error) {
        if (error instanceof PublicReadBusy) throw new ApiError(503, error.message, 'guest_busy');
        if (
          error instanceof RegistryRefusal &&
          (error.refusal === 'item_unknown' || error.refusal === 'item_withdrawn')
        )
          throw new ApiError(404, 'this registry does not offer that', 'item_unknown');
        throw memberFailure(error);
      }
    },
  });
  return [
    route('/v1/shared/public/:registryId/manifest', async (context, id) => {
      // An unchanged manifest is answered from the revision alone: no signing for a 304.
      const revision = await deps.registries.publicManifestRevision(id);
      if (conditionalTag(context.request, `"${String(revision)}"`).held)
        return tagged(context.request, revision, undefined);
      const signed = await deps.registries.publicManifest(id);
      return tagged(context.request, signed.manifest.revision, signed);
    }),
    route('/v1/shared/public/:registryId/items/:itemId/versions', async (context, id) => {
      const item = itemOf(context);
      const revision = await deps.registries.publicVersionsRevision(id, item);
      if (conditionalTag(context.request, `"${String(revision)}"`).held)
        return tagged(context.request, revision, undefined);
      const signed = await deps.registries.publicVersions(id, item);
      return tagged(context.request, signed.versions.revision, signed);
    }),
    route('/v1/shared/public/:registryId/items/:itemId/:version', async (context, id) => {
      const item = itemOf(context);
      const version = context.params.get('version') ?? '';
      if (!/^[1-9][0-9]{0,8}$/u.test(version))
        throw new ApiError(404, 'this registry does not offer that', 'item_unknown');
      return jsonResponse(await deps.registries.publicItem(id, item, Number(version)));
    }),
  ];
}
