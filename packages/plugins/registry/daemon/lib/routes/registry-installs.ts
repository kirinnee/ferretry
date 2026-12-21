import { CAPABILITIES } from '@ferretry/core-gate/contract';
/**
 * Installing a registry item from a signed file: `/v1/registry-installs`. The domain is
 * `registry-installs/service.ts`; the wire is `@ferretry/protocol` registry-install.
 *
 * ONE ROUTE PER SCOPE, because a route declares exactly one capability and the scopes are governed by
 * different ones: a project is the person's repository (`filesystem`), a runtime is the fleet (`fleet`).
 * A preview is a read with a body (`use`); an apply or a removal changes something (`configure`).
 *
 * WHO MAY. A ferret may preview and list: it writes nothing. It may NOT install or remove — an item is
 * instructions a ferret would follow and a program this machine would run, and a ferret that could add
 * one could hand itself a way around everything else. That is the owner's act, refused before a body is
 * read. A governed device installs only with a passkey proved for THIS act (`registry-install`) — never
 * the unlock's, which opens the machine and is not a proof for an act — and the proof is CLAIMED
 * atomically at admission, so one confirmation buys one install even when two applies race. The machine's
 * own `fy` is ungoverned and its CLI asks y/N instead. Removing never asks for a passkey: taking
 * something away is the safe direction. Neither does STAY / SKIP (`PATCH …/:installId`): it records a choice about
 * future versions and touches no file, so it is the person's act (no ferret) but needs no proof. Replacing edits
 * you made is still an apply, so it still needs the `registry-install` passkey.
 *
 * A PREVIEW BELONGS TO ITS CALLER. It is applied only by the caller that reviewed it (a paired device, the
 * host, or a ferret), so one caller cannot apply, or evict, what another reviewed.
 *
 * The deeper `preview` paths are registered before the scope paths so no pattern shadows another.
 */
import {
  REGISTRY_INSTALL_PREVIEW_MAX_BODY_BYTES,
  type RegistryInstall,
  type RegistryInstalled,
  RegistryInstallIdSchema,
  type RegistryInstallList,
  type RegistryInstallTargets,
  type RegistryInstallPreview,
  RegistryInstallPreviewRequestSchema,
  RegistryInstallPrefsRequestSchema,
  RegistryInstallRequestSchema,
  type RegistryInstallRemoved,
  type RegistryInstallRefusal,
  type RegistryInstallScope,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '../boundary.ts';
import { isAgentCaller } from '../http.ts';
import { parseBody } from '../body.ts';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import type { CapabilityDemand } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { type ApiResponse, decodeParameter } from '@ferretry/kernel/contract';
import { jsonResponse } from '@ferretry/kernel/contract';
import type { ApiRoute, RouteContext } from '../http.ts';
import { RegistryInstallRefusalError } from '../registry-installs/ports.ts';
import { RegistryInstallStateError } from '../registry-installs/store.ts';
import type {
  RegistryInstallPrefsRequest,
  RegistryInstallPreviewRequest,
  RegistryInstallRequest,
} from '../boundary.ts';
import type { RegistryCaller } from '../registry-installs/service.ts';
import type { FreshStepUpContext } from '../item-runtime.ts';
import { RegistryItemRefusal } from '../../../contract/items/index.ts';

/** The eight acts, from the parsed request to the answer the caller sees. */
export interface RegistryInstallSubsystem {
  requiresPasskey?(previewId: string, caller: RegistryCaller): boolean;
  list(): Promise<RegistryInstallList>;
  targets(): Promise<RegistryInstallTargets>;
  preview(
    scope: RegistryInstallScope,
    request: RegistryInstallPreviewRequest,
    caller: RegistryCaller,
  ): Promise<RegistryInstallPreview>;
  apply(
    scope: RegistryInstallScope,
    request: RegistryInstallRequest,
    caller: RegistryCaller,
    governance: CallerGovernance | undefined,
  ): Promise<RegistryInstalled>;
  remove(
    scope: RegistryInstallScope,
    installId: string,
    governance: CallerGovernance | undefined,
    freshStepUp: FreshStepUpContext,
  ): Promise<RegistryInstallRemoved>;
  setPrefs(
    scope: RegistryInstallScope,
    installId: string,
    request: RegistryInstallPrefsRequest,
  ): Promise<RegistryInstall>;
}

const FILESYSTEM_USE = { capability: CAPABILITIES.filesystem, axis: 'use' } as const satisfies CapabilityDemand;
const FILESYSTEM_CONFIGURE = {
  capability: CAPABILITIES.filesystem,
  axis: 'configure',
} as const satisfies CapabilityDemand;
const FLEET_USE = { capability: CAPABILITIES.fleet, axis: 'use' } as const satisfies CapabilityDemand;
const FLEET_CONFIGURE = { capability: CAPABILITIES.fleet, axis: 'configure' } as const satisfies CapabilityDemand;
const SECRETS_USE = { capability: CAPABILITIES.secrets, axis: 'use' } as const satisfies CapabilityDemand;

const demandFor = (scope: RegistryInstallScope) => (scope === 'project' ? FILESYSTEM_CONFIGURE : FLEET_CONFIGURE);

/** Each refusal's HTTP status. A wrong request is 4xx, a thing in the way is 409, and a missing one is 404. */
const REFUSAL_STATUS: Readonly<Record<RegistryInstallRefusal, number>> = {
  registry_signature_invalid: 422,
  registry_item_mismatch: 422,
  registry_publisher_changed: 409,
  registry_revision_older: 409,
  registry_downgrade: 409,
  registry_item_invalid: 422,
  registry_not_installable: 422,
  registry_target_unknown: 404,
  registry_preview_unknown: 404,
  registry_preview_expired: 410,
  registry_bindings_invalid: 422,
  registry_install_conflict: 409,
  registry_install_edited: 409,
  registry_install_unknown: 404,
  registry_waiting: 409,
  registry_item_withdrawn: 409,
  registry_publisher_blocked: 409,
};

/** Restates a refusal in the HTTP vocabulary. */
export function refuse(error: unknown): never {
  if (error instanceof RegistryInstallRefusalError)
    throw new ApiError(REFUSAL_STATUS[error.code], error.message, error.code);
  if (error instanceof RegistryItemRefusal)
    throw new ApiError(error.code === 'fleet_change_unknown' ? 404 : 409, error.message, error.code);
  if (error instanceof RegistryInstallStateError)
    throw new ApiError(500, error.message, 'registry_installs_unreadable');
  throw error;
}

async function answer(work: () => Promise<unknown>): Promise<ApiResponse> {
  return jsonResponse(await work().catch(refuse));
}

function ownerOnly(context: RouteContext, act: string): void {
  if (isAgentCaller(context)) throw new ApiError(403, `a ferret cannot ${act}; the owner does`, 'forbidden');
}

/**
 * Who is asking, as a preview and its apply must agree: a paired device by its id, any ferret as one
 * caller, and the host's own shell as another. Derived from the credential, never from the body.
 */
export function callerOf(context: RouteContext): RegistryCaller {
  const credential = context.credential;
  const id =
    credential?.tokenClass === 'device'
      ? `device:${credential.principal.holder}`
      : isAgentCaller(context)
        ? 'agents'
        : 'host';
  // Registries' secret-name picker is for a PERSON: a ferret through Registries is told no names, on a preview as on an
  // install. Gate marks a ferret's call local and so ungoverned (always allowed), so the capability alone would let
  // one through; the caller's kind is asked first. For a person it is the `secrets` capability's `use` axis.
  return { id, mayListSecrets: !isAgentCaller(context) && context.governance?.decide(SECRETS_USE).allowed === true };
}

/**
 * Claims the passkey proof for this act, atomically, and answers the refusal when a governed caller holds
 * none (or someone else already spent it). `undefined` means it may go on; an ungoverned caller needs none.
 */
function claimPasskey(context: RouteContext, scope: RegistryInstallScope, required = false): ApiResponse | undefined {
  if (
    (!required && context.governance?.governed !== true) ||
    context.claimFreshStepUp?.(STEP_UP_ACTS.registryInstall) === true
  )
    return undefined;
  return jsonResponse(
    {
      error: 'installing from a registry needs a passkey confirmation for it, from this device',
      code: STEP_UP_REQUIRED_CODE,
      demand: { ...demandFor(scope), act: STEP_UP_ACTS.registryInstall },
    } satisfies StepUpRequiredBody,
    403,
  );
}

const freshStepUpOf = (context: RouteContext): FreshStepUpContext => ({
  claim: () => context.claimFreshStepUp?.(STEP_UP_ACTS.enableAgentControl) === true,
  agent: isAgentCaller(context),
});

function installId(context: RouteContext): string {
  const parsed = RegistryInstallIdSchema.safeParse(decodeParameter(context.params.get('installId') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the install id in the path is not usable', 'invalid_install_id');
  return parsed.data;
}

type Handler = ApiRoute['handle'];

const previewHandler =
  (scope: RegistryInstallScope, subsystem: RegistryInstallSubsystem): Handler =>
  async context => {
    const request = await parseBody(context.request, RegistryInstallPreviewRequestSchema, {
      maxBytes: REGISTRY_INSTALL_PREVIEW_MAX_BODY_BYTES,
    });
    return await answer(() => subsystem.preview(scope, request, callerOf(context)));
  };

const applyHandler =
  (scope: RegistryInstallScope, subsystem: RegistryInstallSubsystem): Handler =>
  async context => {
    ownerOnly(context, 'install from a registry');
    const request = await parseBody(context.request, RegistryInstallRequestSchema);
    const refusal = claimPasskey(
      context,
      scope,
      subsystem.requiresPasskey?.(request.previewId, callerOf(context)) === true,
    );
    if (refusal !== undefined) return refusal;
    return await answer(() => subsystem.apply(scope, request, callerOf(context), context.governance));
  };

const removeHandler =
  (scope: RegistryInstallScope, subsystem: RegistryInstallSubsystem): Handler =>
  async context => {
    ownerOnly(context, 'remove a registry install');
    const id = installId(context);
    return await answer(() => subsystem.remove(scope, id, context.governance, freshStepUpOf(context)));
  };

const prefsHandler =
  (scope: RegistryInstallScope, subsystem: RegistryInstallSubsystem): Handler =>
  async context => {
    ownerOnly(context, 'change what a registry install does about new versions');
    const id = installId(context);
    const request = await parseBody(context.request, RegistryInstallPrefsRequestSchema);
    return await answer(() => subsystem.setPrefs(scope, id, request));
  };

/** This subsystem's route table. Every path is a literal, so the route-agreement pass can hold each one to a client. */
export function registryInstallRoutes(subsystem: RegistryInstallSubsystem): readonly ApiRoute[] {
  return [
    {
      method: 'POST',
      path: '/v1/registry-installs/machine/preview',
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_USE,
      noStore: true,
      handle: previewHandler('machine', subsystem),
    },
    {
      method: 'POST',
      path: '/v1/registry-installs/machine',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_CONFIGURE,
      noStore: true,
      handle: applyHandler('machine', subsystem),
    },
    {
      method: 'DELETE',
      path: '/v1/registry-installs/machine/:installId',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_CONFIGURE,
      noStore: true,
      handle: removeHandler('machine', subsystem),
    },
    {
      method: 'PATCH',
      path: '/v1/registry-installs/machine/:installId',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_USE,
      noStore: true,
      handle: prefsHandler('machine', subsystem),
    },
    {
      method: 'POST',
      path: '/v1/registry-installs/project/preview',
      minimum: 'operator',
      caller: 'any',
      capability: FILESYSTEM_USE,
      noStore: true,
      handle: previewHandler('project', subsystem),
    },
    {
      method: 'POST',
      path: '/v1/registry-installs/runtime/preview',
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_USE,
      noStore: true,
      handle: previewHandler('runtime', subsystem),
    },
    {
      method: 'POST',
      path: '/v1/registry-installs/project',
      minimum: 'operator',
      caller: 'person',
      capability: FILESYSTEM_CONFIGURE,
      noStore: true,
      handle: applyHandler('project', subsystem),
    },
    {
      method: 'POST',
      path: '/v1/registry-installs/runtime',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_CONFIGURE,
      noStore: true,
      handle: applyHandler('runtime', subsystem),
    },
    {
      method: 'GET',
      path: '/v1/registry-installs/targets',
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_USE,
      noStore: true,
      handle: async () => await answer(() => subsystem.targets()),
    },
    {
      method: 'GET',
      path: '/v1/registry-installs',
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_USE,
      noStore: true,
      handle: async () => await answer(() => subsystem.list()),
    },
    {
      method: 'DELETE',
      path: '/v1/registry-installs/project/:installId',
      minimum: 'operator',
      caller: 'person',
      capability: FILESYSTEM_CONFIGURE,
      noStore: true,
      handle: removeHandler('project', subsystem),
    },
    {
      method: 'DELETE',
      path: '/v1/registry-installs/runtime/:installId',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_CONFIGURE,
      noStore: true,
      handle: removeHandler('runtime', subsystem),
    },
    {
      method: 'PATCH',
      path: '/v1/registry-installs/project/:installId',
      minimum: 'operator',
      caller: 'person',
      capability: FILESYSTEM_USE,
      noStore: true,
      handle: prefsHandler('project', subsystem),
    },
    {
      method: 'PATCH',
      path: '/v1/registry-installs/runtime/:installId',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_USE,
      noStore: true,
      handle: prefsHandler('runtime', subsystem),
    },
  ];
}
