import { CAPABILITIES, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { CODE_PUBLICATION_REFUSAL } from '../../../contract/wire/shared-registry-owner.ts';
/**
 * The registries this machine publishes (docs/registry.md § The publisher side). The domain is
 * `shared-registries/`; the wire is `@ferretry/protocol` shared-registry-owner.
 *
 * Every route is `sharing`/`use`. A governed caller therefore proves a passkey for it, because what leaves
 * through the export is the contents of skills and the shape of MCP setups.
 *
 * A FERRET HOLDS THE ADMIN TOKEN BUT MAY ONLY LIST. Making a registry, adding to it, publishing, withdrawing
 * and exporting are the owner's (`ownerOnly`): a prompt-injected agent that could publish would be one that
 * could hand a skill, or a server's address, to whoever the owner next sends the file to.
 *
 * Nothing here reads a request body for the audit log. The decorator records ids, versions and digests from
 * the ANSWER (`lib/audit/routes.ts`), never what an item holds.
 */
import {
  AddRegistryItemRequestSchema,
  RegistryItemPreviewRequestSchema,
  CreateRegistryRequestSchema,
  ExportRegistryRequestSchema,
  MakeCurrentRequestSchema,
  PreviewSharedItemVersionRequestSchema,
  PublishRegistryVersionRequestSchema,
  PublishSharedItemVersionRequestSchema,
  QuickAddRequestSchema,
  QuickAddUndoRequestSchema,
  RetireVersionRequestSchema,
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
  UpdateRegistryRequestSchema,
} from '../boundary.ts';
import { isAgentCaller } from '../http.ts';
import { parseBody } from '../body.ts';
import type { CapabilityDemand } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { type ApiResponse, decodeParameter, queryValue } from '@ferretry/kernel/contract';
import { jsonResponse } from '@ferretry/kernel/contract';
import type { ApiRoute, RouteContext } from '../http.ts';
import { RegistryRefusal, type RegistryRefusalCode } from '../shared-registries/refusal.ts';
import type { SharedRegistryService, PluginAuthorization } from '../shared-registries/service.ts';

const SHARING_USE = { capability: CAPABILITIES.sharing, axis: 'use' } as const satisfies CapabilityDemand;

const pluginAuthorization =
  (context: RouteContext): PluginAuthorization =>
  subject => {
    ownerOnly(context, 'publish or export a plugin');
    if (context.claimFreshStepUp?.(STEP_UP_ACTS.publishCode, subject) === true) return;
    throw new ApiError(
      CODE_PUBLICATION_REFUSAL.status,
      CODE_PUBLICATION_REFUSAL.body.error,
      CODE_PUBLICATION_REFUSAL.body.code,
      undefined,
      { demand: { ...CODE_PUBLICATION_REFUSAL.body.demand, subject } },
    );
  };

export interface SharedRegistrySubsystem {
  readonly registries: Pick<
    SharedRegistryService,
    | 'list'
    | 'listItems'
    | 'create'
    | 'update'
    | 'remove'
    | 'previewItem'
    | 'addItem'
    | 'publishVersion'
    | 'getItem'
    | 'currentOf'
    | 'itemVersion'
    | 'itemChanges'
    | 'previewItemVersion'
    | 'publishItemVersion'
    | 'makeCurrent'
    | 'setRetired'
    | 'withdraw'
    | 'exportRegistry'
    | 'quickAdd'
    | 'undoQuickAdd'
  >;
}

/**
 * How each refusal answers. A damaged store and a file that would not verify are this machine's fault, so
 * they are 500s; no identity to sign with is a 503; the rest are the caller's to fix.
 */
const STATUS: Readonly<Record<RegistryRefusalCode, number>> = {
  registry_unknown: 404,
  item_unknown: 404,
  item_withdrawn: 409,
  name_taken: 409,
  registry_full: 409,
  registries_full: 409,
  items_full: 409,
  item_listed: 409,
  current_changed: 409,
  public_unavailable: 400,
  source_unknown: 404,
  source_ambiguous: 409,
  source_refused: 422,
  changed_since_preview: 409,
  nothing_to_publish: 409,
  same_as_version: 409,
  version_unknown: 404,
  version_current: 409,
  version_retired: 409,
  version_linked: 409,
  version_before_join: 409,
  signing_unavailable: 503,
  store_damaged: 500,
  export_failed: 500,
  export_too_big: 413,
  undo_expired: 410,
};

async function answer(
  work: () => Promise<unknown>,
  success: number | ((answered: unknown) => number) = 200,
): Promise<ApiResponse> {
  try {
    const answered = await work();
    return jsonResponse(answered, typeof success === 'number' ? success : success(answered));
  } catch (error) {
    if (error instanceof RegistryRefusal) throw new ApiError(STATUS[error.refusal], error.message, error.refusal);
    throw error;
  }
}

/** A ferret lists. It does not publish. */
function ownerOnly(context: RouteContext, act: string): void {
  if (!isAgentCaller(context)) return;
  throw new ApiError(
    403,
    `a ferret cannot ${act}; the owner does. A registry hands skills and MCP setups to other machines, so the owner makes, changes and exports it.`,
    'forbidden',
  );
}

/**
 * A ferret keeps only today's view of an item: the current version, the one every registry serves. An older or
 * not-yet-current version is the owner's to read, because it can hold what the owner took out on purpose.
 */
async function currentOnlyForAFerret(
  context: RouteContext,
  registries: SharedRegistrySubsystem['registries'],
  item: string,
  versions: readonly number[],
): Promise<void> {
  if (!isAgentCaller(context)) return;
  const current = await registries.currentOf(item);
  if (versions.every(version => version === current)) return;
  throw new ApiError(
    403,
    'a ferret reads only the current version of an item; the owner reads the others.',
    'forbidden',
  );
}

/** Who tapped, from the credential and never the body: a paired device, the agents, or the host's own shell. */
function callerOf(context: RouteContext): string {
  const credential = context.credential;
  if (credential?.tokenClass === 'device') return `device:${credential.principal.holder}`;
  return isAgentCaller(context) ? 'agents' : 'host';
}

function registryId(context: RouteContext): string {
  const parsed = SharedRegistryIdSchema.safeParse(decodeParameter(context.params.get('id') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(404, 'there is no such registry', 'registry_unknown');
  return parsed.data;
}

function itemId(context: RouteContext): string {
  const parsed = SharedRegistryItemIdSchema.safeParse(decodeParameter(context.params.get('itemId') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(404, 'there is no such item', 'item_unknown');
  return parsed.data;
}

/** A version number as the wire writes it: digits, from 1. Anything else is a version nobody published. */
function versionNumber(value: string | undefined): number {
  const parsed = /^[1-9][0-9]{0,8}$/u.test(value ?? '') ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed)) throw new ApiError(404, 'there is no such version', 'version_unknown');
  return parsed;
}

export function sharedRegistryRoutes(subsystem: SharedRegistrySubsystem): readonly ApiRoute[] {
  const { registries } = subsystem;
  return [
    {
      method: 'GET',
      path: '/v1/registries',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async context =>
        await answer(() => registries.list({ sourceState: queryValue(context.request, 'sourceState') === '1' })),
    },
    {
      method: 'GET',
      path: '/v1/registry-items',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async context =>
        await answer(() => registries.listItems({ sourceState: queryValue(context.request, 'sourceState') === '1' })),
    },
    {
      method: 'GET',
      path: '/v1/registry-items/:itemId',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        const item = itemId(context);
        return await answer(() =>
          registries.getItem(item, { sourceState: queryValue(context.request, 'sourceState') === '1' }),
        );
      },
    },
    {
      method: 'GET',
      path: '/v1/registry-items/:itemId/versions/:version',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        const item = itemId(context);
        const version = versionNumber(decodeParameter(context.params.get('version') ?? ''));
        return await answer(async () => {
          await currentOnlyForAFerret(context, registries, item, [version]);
          return await registries.itemVersion(item, version);
        });
      },
    },
    {
      method: 'GET',
      path: '/v1/registry-items/:itemId/changes',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        const item = itemId(context);
        const from = versionNumber(queryValue(context.request, 'from'));
        const to = versionNumber(queryValue(context.request, 'to'));
        return await answer(async () => {
          await currentOnlyForAFerret(context, registries, item, [from, to]);
          return await registries.itemChanges(item, from, to);
        });
      },
    },
    {
      method: 'POST',
      path: '/v1/registry-items/:itemId/versions/preview',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        const item = itemId(context);
        await parseBody(context.request, PreviewSharedItemVersionRequestSchema);
        return await answer(() => registries.previewItemVersion(item));
      },
    },
    {
      method: 'POST',
      path: '/v1/registry-items/:itemId/versions',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'publish a new version of an item');
        const item = itemId(context);
        const request = await parseBody(context.request, PublishSharedItemVersionRequestSchema);
        return await answer(() => registries.publishItemVersion(item, request, pluginAuthorization(context)), 201);
      },
    },
    {
      method: 'PUT',
      path: '/v1/registry-items/:itemId/current',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'choose which version of an item is current');
        const item = itemId(context);
        const request = await parseBody(context.request, MakeCurrentRequestSchema);
        return await answer(() => registries.makeCurrent(item, request, pluginAuthorization(context)));
      },
    },
    {
      method: 'PATCH',
      path: '/v1/registry-items/:itemId/versions/:version',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'retire a version of an item');
        const item = itemId(context);
        const version = versionNumber(context.params.get('version'));
        const request = await parseBody(context.request, RetireVersionRequestSchema);
        return await answer(() => registries.setRetired(item, version, request.retired));
      },
    },
    {
      method: 'POST',
      path: '/v1/registries',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'make a registry');
        const request = await parseBody(context.request, CreateRegistryRequestSchema);
        return await answer(() => registries.create(request), 201);
      },
    },
    {
      method: 'PATCH',
      path: '/v1/registries/:id',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'change a registry');
        const id = registryId(context);
        const request = await parseBody(context.request, UpdateRegistryRequestSchema);
        return await answer(() => registries.update(id, request));
      },
    },
    {
      method: 'DELETE',
      path: '/v1/registries/:id',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'delete a registry');
        const id = registryId(context);
        return await answer(() => registries.remove(id));
      },
    },
    {
      method: 'POST',
      path: '/v1/registries/:id/items/preview',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        const id = registryId(context);
        const request = await parseBody(context.request, RegistryItemPreviewRequestSchema);
        return await answer(() => registries.previewItem(id, request));
      },
    },
    {
      method: 'POST',
      path: '/v1/registries/:id/items',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'add an item to a registry');
        const id = registryId(context);
        const request = await parseBody(context.request, AddRegistryItemRequestSchema);
        return await answer(() => registries.addItem(id, request, pluginAuthorization(context)), 201);
      },
    },
    {
      method: 'POST',
      path: '/v1/registries/:id/items/:itemId/versions',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'publish a new version of a registry item');
        const id = registryId(context);
        const item = itemId(context);
        const request = await parseBody(context.request, PublishRegistryVersionRequestSchema);
        return await answer(() => registries.publishVersion(id, item, request, pluginAuthorization(context)), 201);
      },
    },
    {
      method: 'DELETE',
      path: '/v1/registries/:id/items/:itemId',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'withdraw a registry item');
        const id = registryId(context);
        const item = itemId(context);
        return await answer(() => registries.withdraw(id, item));
      },
    },
    {
      method: 'POST',
      path: '/v1/registry-items/quick-add',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'add to the default registry');
        const request = await parseBody(context.request, QuickAddRequestSchema);
        return await answer(
          () => registries.quickAdd(callerOf(context), request),
          answered => ((answered as { outcome?: unknown }).outcome === 'added' ? 201 : 200),
        );
      },
    },
    {
      method: 'POST',
      path: '/v1/registry-items/quick-add/undo',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'undo an add to the default registry');
        const request = await parseBody(context.request, QuickAddUndoRequestSchema);
        return await answer(() => registries.undoQuickAdd(callerOf(context), request.token));
      },
    },
    {
      method: 'POST',
      path: '/v1/registries/:id/export',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'export a registry');
        const id = registryId(context);
        const request = await parseBody(context.request, ExportRegistryRequestSchema);
        return await answer(() => registries.exportRegistry(id, request, pluginAuthorization(context)));
      },
    },
  ];
}

export { STATUS as REGISTRY_REFUSAL_STATUS };
