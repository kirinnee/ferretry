import { CAPABILITIES } from '@ferretry/core-gate/contract';
/**
 * The people a registry is shared with, and the codes that let them in (docs/registry.md § Members). The domain
 * is `registry-members/`; the wire is `@ferretry/protocol` registry-member.
 *
 * Every route is `sharing`/`use`. A FERRET HOLDS THE ADMIN TOKEN BUT MAY ONLY LIST: minting, ending, renaming,
 * revoking and removing are the owner's (`ownerOnly`). A prompt-injected agent that could mint a share could
 * hand a stranger every skill and MCP setup on this machine.
 *
 * MINTING ADDS ACCESS, so a governed caller proves a fresh passkey for the act `share-registry` alone, claimed
 * atomically (a replayed proof is refused) exactly as a registry install claims its own. Ending, revoking and
 * removing only take access away and ask for nothing.
 *
 * THE CODE AND THE LINK LEAVE THIS MACHINE IN ONE ANSWER: the mint's. Nothing else here can return either —
 * the list view has no field for one, and the audit decorator reads only the named response fields.
 */
import {
  RegistryMemberIdSchema,
  RegistryMemberNameSchema,
  RegistryMemberKeyIdSchema,
  RegistryMemberRenameRequestSchema,
  RegistryShareIdSchema,
  RegistryShareMintRequestSchema,
  SharedRegistryIdSchema,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '../boundary.ts';
import { isAgentCaller } from '../http.ts';
import { parseBody } from '../body.ts';
import type { CapabilityDemand } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { type ApiResponse, decodeParameter } from '@ferretry/kernel/contract';
import { jsonResponse } from '@ferretry/kernel/contract';
import type { ApiRoute, RouteContext } from '../http.ts';
import {
  REGISTRY_MEMBER_STATUS,
  RegistryMemberRefusal,
  type RegistryMemberRefusalCode,
} from '../registry-members/refusal.ts';
import type { RegistryMemberService } from '../registry-members/service.ts';

const SHARING_USE = { capability: CAPABILITIES.sharing, axis: 'use' } as const satisfies CapabilityDemand;

export interface RegistryMemberSubsystem {
  readonly members: Pick<
    RegistryMemberService,
    | 'mint'
    | 'markNewPasskey'
    | 'listShares'
    | 'endShare'
    | 'removeIdentitiesOf'
    | 'listMembers'
    | 'renameMember'
    | 'revokeMember'
    | 'removeKey'
    | 'removeRegistry'
  >;
}

async function answer(work: () => Promise<unknown>, success = 200): Promise<ApiResponse> {
  try {
    return jsonResponse(await work(), success);
  } catch (error) {
    if (error instanceof RegistryMemberRefusal)
      throw new ApiError(
        REGISTRY_MEMBER_STATUS[error.refusal],
        error.message,
        error.refusal,
        undefined,
        error.memberId === undefined ? undefined : { memberId: error.memberId },
      );
    throw error;
  }
}

/** A ferret lists. It does not change who can read what. */
function ownerOnly(context: RouteContext, act: string): void {
  if (!isAgentCaller(context)) return;
  throw new ApiError(
    403,
    `a ferret cannot ${act}; the owner does. Sharing a registry lets another person read skills and MCP setups from this machine.`,
    'forbidden',
  );
}

/**
 * Claims the passkey proof for minting, atomically. `undefined` means it may go on; an ungoverned caller (the
 * machine's own `fy`) needs none.
 */
function claimPasskey(context: RouteContext): ApiResponse | undefined {
  if (context.governance?.governed !== true || context.claimFreshStepUp?.(STEP_UP_ACTS.shareRegistry) === true)
    return undefined;
  return jsonResponse(
    {
      error: 'sharing a registry needs a passkey confirmation for it, from this device',
      code: STEP_UP_REQUIRED_CODE,
      demand: { ...SHARING_USE, act: STEP_UP_ACTS.shareRegistry },
    } satisfies StepUpRequiredBody,
    403,
  );
}

function pathId(
  context: RouteContext,
  name: string,
  parse: (text: string) => { success: boolean; data?: string },
  what: string,
  code: RegistryMemberRefusalCode,
): string {
  const parsed = parse(decodeParameter(context.params.get(name) ?? '') ?? '');
  if (!parsed.success || parsed.data === undefined) throw new ApiError(404, `there is no such ${what}`, code);
  return parsed.data;
}

const shareId = (context: RouteContext): string =>
  pathId(context, 'shareId', text => RegistryShareIdSchema.safeParse(text), 'share', 'share_unknown');
const memberId = (context: RouteContext): string =>
  pathId(context, 'memberId', text => RegistryMemberIdSchema.safeParse(text), 'member', 'member_unknown');
const keyId = (context: RouteContext): string =>
  pathId(context, 'keyId', text => RegistryMemberKeyIdSchema.safeParse(text), 'browser', 'member_key_unknown');
const registryId = (context: RouteContext): string =>
  pathId(context, 'registryId', text => SharedRegistryIdSchema.safeParse(text), 'registry', 'registry_unknown');

/**
 * `?name=` on the people list: which person, if any, holds that user ID, so the share sheet can say so before a
 * code is made. Any other parameter, or a name that could never be one, is refused rather than ignored.
 */
function lookupName(context: RouteContext): string | undefined {
  for (const [name] of context.request.query) {
    if (name !== 'name') throw new ApiError(400, `unknown parameter ${name}`, 'unknown_parameter');
  }
  const raw = context.request.query.get('name')?.[0];
  if (raw === undefined) return undefined;
  const parsed = RegistryMemberNameSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? 'not a user ID', 'invalid_name');
  return parsed.data;
}

/** This subsystem's route table. Every path is a literal, so the route-agreement pass can hold each one to a client. */
export function registryMemberRoutes(subsystem: RegistryMemberSubsystem): readonly ApiRoute[] {
  const { members } = subsystem;
  return [
    {
      method: 'POST',
      path: '/v1/registry-shares',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'share a registry');
        const request = await parseBody(context.request, RegistryShareMintRequestSchema);
        const refusal = claimPasskey(context);
        if (refusal !== undefined) return refusal;
        return await answer(() => members.mint(request), 201);
      },
    },
    {
      // "They need a new passkey" (D8) on a live invite. Putting it ON widens who a code can add, so it takes the
      // owner's fresh passkey like minting does; it is never set by anything but this call or the mint request.
      method: 'PUT',
      path: '/v1/registry-shares/:shareId/new-passkey',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'approve a new passkey for an invite');
        const id = shareId(context);
        const refusal = claimPasskey(context);
        if (refusal !== undefined) return refusal;
        return await answer(() => members.markNewPasskey(id, true));
      },
    },
    {
      method: 'DELETE',
      path: '/v1/registry-shares/:shareId/new-passkey',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'take back the approval of a new passkey');
        const id = shareId(context);
        return await answer(() => members.markNewPasskey(id, false));
      },
    },
    {
      method: 'GET',
      path: '/v1/registry-shares',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async () => await answer(() => members.listShares()),
    },
    {
      method: 'DELETE',
      path: '/v1/registry-shares/:shareId',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'end a share');
        const id = shareId(context);
        return await answer(() => members.endShare(id));
      },
    },
    {
      // Remove all: the DAEMON finds every identity this code made, in the same queue as the joins that make them.
      method: 'DELETE',
      path: '/v1/registry-shares/:shareId/members',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'remove the people a code made');
        const id = shareId(context);
        return await answer(() => members.removeIdentitiesOf(id));
      },
    },
    {
      method: 'GET',
      path: '/v1/registry-members',
      minimum: 'operator',
      caller: 'any',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        const name = lookupName(context);
        return await answer(() => members.listMembers(name));
      },
    },
    {
      method: 'PATCH',
      path: '/v1/registry-members/:memberId',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'rename a person');
        const id = memberId(context);
        const request = await parseBody(context.request, RegistryMemberRenameRequestSchema);
        return await answer(() => members.renameMember(id, request.label));
      },
    },
    {
      method: 'DELETE',
      path: '/v1/registry-members/:memberId',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'remove a person');
        const id = memberId(context);
        return await answer(() => members.revokeMember(id));
      },
    },
    {
      method: 'DELETE',
      path: '/v1/registry-members/:memberId/keys/:keyId',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, "remove a person's browser");
        const member = memberId(context);
        const key = keyId(context);
        return await answer(() => members.removeKey(member, key));
      },
    },
    {
      method: 'DELETE',
      path: '/v1/registry-members/:memberId/registries/:registryId',
      minimum: 'operator',
      caller: 'person',
      capability: SHARING_USE,
      noStore: true,
      handle: async context => {
        ownerOnly(context, 'take a registry away from a person');
        const member = memberId(context);
        const registry = registryId(context);
        return await answer(() => members.removeRegistry(member, registry));
      },
    },
  ];
}
