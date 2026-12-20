import {
  type RegistryShareRefusal,
  type MemberJoinedResponse,
  PasskeyOptionsRequestSchema,
  PasskeyRegistrationOptionsSchema,
  PasskeyRegistrationSchema,
  PasskeyViewSchema,
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
  SharedContractSchema,
  SharedMeSchema,
  SharedRedeemRequestSchema,
  SharedRedeemResponseSchema,
  type SignedRegistryItemVersions,
  type SignedRegistryManifest,
  type SharedRegistryItem,
  StepUpAssertionSchema,
  StepUpOptionsSchema,
  UnlockGrantedSchema,
} from '../boundary.ts';
import {
  ApiError,
  errorResponse,
  jsonResponse,
  conditionalTag,
  decodeParameter,
  type ApiRequest,
  type ApiResponse,
  type RouteParameters,
  type RoutePattern,
} from '@ferretry/kernel/contract';
import { parseBody } from '../body.ts';
import type { AuditEntry } from '../audit.ts';
import { RegistryRefusal, type RegistryRefusalCode } from '../shared-registries/refusal.ts';
import type { MemberPasskeyOutcome, MemberPasskeyRefusal, MemberPasskeyService } from './passkeys.ts';
import type { MemberAuditSink } from './ports.ts';
import type { LiveMemberSessions } from './sessions.ts';
import { REGISTRY_MEMBER_STATUS, RegistryMemberRefusal } from './refusal.ts';
import type { RegistryMemberService, MemberAccess } from './service.ts';
interface SharedRegistryReader {
  registries(): Promise<readonly { readonly id: string; readonly name: string; readonly revision: number }[]>;
  signedManifest(registryId: string): Promise<SignedRegistryManifest>;
  versionsRevision(registryId: string, itemId: string): Promise<number>;
  signedVersions(registryId: string, itemId: string): Promise<SignedRegistryItemVersions>;
  frozenItem(registryId: string, itemId: string, version: number): Promise<SharedRegistryItem>;
}

type SharedPublisher = Pick<MemberJoinedResponse, 'daemonId' | 'daemonName' | 'carriers'>;

export interface SharedRouteDeps {
  readonly members: Pick<
    RegistryMemberService,
    'ready' | 'access' | 'admitRedeem' | 'commitRedeem' | 'release' | 'removeKey'
  >;
  readonly passkeys: MemberPasskeyService;
  readonly sessions: Pick<LiveMemberSessions, 'spare'>;
  readonly registries: SharedRegistryReader;
  readonly publisher: () => SharedPublisher;
  /** This plugin's own effective contract hash (`kernel.contract.hash`); never another package's. */
  readonly contractHash: () => string;
  readonly audit: MemberAuditSink;
  readonly now: () => number;
}

interface SharedRouteContext {
  readonly request: ApiRequest;
  readonly params: RouteParameters;
  readonly access: MemberAccess;
  readonly appSession: string;
  readonly sessionId: string;
}

export interface SharedRoute extends RoutePattern {
  readonly needs: 'key' | 'unlocked';
  handle(context: SharedRouteContext): Promise<ApiResponse>;
}

const PASSKEY_STATUS: Readonly<Record<MemberPasskeyRefusal, { readonly status: number; readonly message: string }>> = {
  'origin-not-allowed': {
    status: 403,
    message: 'this copy of the app is not one this machine serves; ask the person who shared with you',
  },
  'registration-closed': {
    status: 403,
    message: 'a passkey can only be added in the ten minutes after you joined, or once you have unlocked',
  },
  'too-many-passkeys': { status: 409, message: 'this browser already holds as many passkeys as it may' },
  'no-passkey': { status: 404, message: 'this copy of the app has no passkey for this machine' },
  'not-verified': { status: 401, message: 'that passkey confirmation did not check out; try again' },
};

const ITEM_VERSION = /^[1-9][0-9]{0,8}$/u;

const ITEM_NOT_OFFERED = 'this registry does not offer that';

async function asNotOffered<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RegistryRefusal && (error.refusal === 'item_unknown' || error.refusal === 'item_withdrawn'))
      throw new ApiError(404, ITEM_NOT_OFFERED, 'item_unknown');
    throw error;
  }
}

const REGISTRY_STATUS: Partial<Record<RegistryRefusalCode, number>> = {
  registry_unknown: 404,
  item_unknown: 404,
  item_withdrawn: 409,
  signing_unavailable: 503,
};

/**
 * What a member route's failure says over the wire, as today's member dispatcher answered it: the domain's own
 * refusals keep their code and status; anything else is left as it was (the kernel answers 500).
 */
export function memberFailure(error: unknown): unknown {
  if (error instanceof RegistryMemberRefusal)
    return new ApiError(REGISTRY_MEMBER_STATUS[error.refusal], error.message, error.refusal);
  if (error instanceof RegistryRefusal)
    return new ApiError(REGISTRY_STATUS[error.refusal] ?? 500, error.message, error.refusal);
  return error;
}

const REDEEM_REFUSAL: Readonly<Record<RegistryShareRefusal, string>> = {
  share_refused: 'that code is not one this machine will take',
  share_other_member: 'that code was made for somebody else, and it is now spent',
  share_new_member: 'that code starts a new member, and this browser already belongs to one here',
  members_full: 'this machine holds as many people as it may',
  member_unknown: 'this browser is not a member here any more',
  member_key_unknown: 'this browser is not registered here any more',
  member_exists: 'someone here already has that user ID',
  registry_unknown: 'a registry in that code is gone',
  share_unknown: 'that code is not one this machine will take',
};

const answer = <T>(outcome: MemberPasskeyOutcome<T>, status = 200): ApiResponse => {
  if (outcome.ok) return jsonResponse(outcome.value, status);
  const { status: code, message } = PASSKEY_STATUS[outcome.refusal];
  return errorResponse(code, message, `member_${outcome.refusal.replaceAll('-', '_')}`);
};

const requireRegistry = (context: SharedRouteContext, raw: string | undefined): string => {
  const decoded = raw === undefined ? undefined : decodeParameter(raw);
  const parsed = SharedRegistryIdSchema.safeParse(decoded);
  // One answer for a registry that is unknown and one that is not this member's: neither says which.
  if (!parsed.success || !context.access.registryIds.includes(parsed.data))
    throw new ApiError(404, 'no such registry', 'registry_unknown');
  return parsed.data;
};

export function sharedRoutes(deps: SharedRouteDeps): readonly SharedRoute[] {
  const caller = (context: SharedRouteContext) => ({ access: context.access, appSession: context.appSession });
  const record = async (entry: AuditEntry): Promise<void> => {
    await deps.audit.record(entry).catch(() => undefined);
  };

  const redeem = async (context: SharedRouteContext): Promise<ApiResponse> => {
    const { code } = await parseBody(context.request, SharedRedeemRequestSchema);
    await deps.members.ready();
    const admission = deps.members.admitRedeem(code, context.access.memberId, deps.now());
    const held = admission.ok ? admission.reservation : undefined;
    let committed = false;
    try {
      // The burn is on disk before ANYTHING is answered: a refusal that spent the code and a redeem that adds
      // nothing included.
      await admission.persisted;
      if (!admission.ok) throw new RegistryMemberRefusal(admission.refusal, REDEEM_REFUSAL[admission.refusal]);
      await deps.members.commitRedeem(admission.reservation, {
        keyId: context.access.keyId,
        clientName: context.access.clientName,
      });
      committed = true;
    } finally {
      if (held !== undefined && !committed) await deps.members.release(held).catch(() => undefined);
    }
    const names = new Map((await deps.registries.registries()).map(registry => [registry.id, registry.name]));
    const added = (held?.added ?? []).flatMap(registryId =>
      names.has(registryId) ? [{ registryId, name: names.get(registryId) ?? '' }] : [],
    );
    return jsonResponse(SharedRedeemResponseSchema.parse({ added }));
  };

  return [
    {
      method: 'POST',
      path: '/v1/shared/passkeys/options',
      needs: 'key',
      handle: async context => {
        const body = await parseBody(context.request, PasskeyOptionsRequestSchema);
        const outcome = await deps.passkeys.registrationOptions(caller(context), body.origin);
        return answer(
          outcome.ok ? { ok: true, value: PasskeyRegistrationOptionsSchema.parse(outcome.value) } : outcome,
        );
      },
    },
    {
      method: 'POST',
      path: '/v1/shared/passkeys',
      needs: 'key',
      handle: async context => {
        const body = await parseBody(context.request, PasskeyRegistrationSchema.omit({ confirmation: true }));
        const outcome = await deps.passkeys.register(caller(context), body);
        return answer(outcome.ok ? { ok: true, value: PasskeyViewSchema.parse(outcome.value) } : outcome, 201);
      },
    },
    {
      method: 'POST',
      path: '/v1/shared/unlock/options',
      needs: 'key',
      handle: async context => {
        const body = await parseBody(context.request, PasskeyOptionsRequestSchema);
        const outcome = await deps.passkeys.unlockOptions(caller(context), body.origin);
        return answer(outcome.ok ? { ok: true, value: StepUpOptionsSchema.parse(outcome.value) } : outcome);
      },
    },
    {
      method: 'POST',
      path: '/v1/shared/unlock',
      needs: 'key',
      handle: async context => {
        const body = await parseBody(context.request, StepUpAssertionSchema.omit({ rotation: true }));
        const outcome = await deps.passkeys.unlock(caller(context), body);
        return answer(outcome.ok ? { ok: true, value: UnlockGrantedSchema.parse(outcome.value) } : outcome);
      },
    },
    {
      method: 'GET',
      path: '/v1/shared/contract',
      needs: 'unlocked',
      handle: async () => jsonResponse(SharedContractSchema.parse({ contract: deps.contractHash() })),
    },
    {
      method: 'GET',
      path: '/v1/shared/me',
      needs: 'unlocked',
      handle: async ({ access }) => {
        const unlockEnds = deps.passkeys.unlockExpiresAt(access.keyId) ?? 0;
        const publisher = deps.publisher();
        const known = new Map((await deps.registries.registries()).map(registry => [registry.id, registry]));
        return jsonResponse(
          SharedMeSchema.parse({
            memberId: access.memberId,
            keyId: access.keyId,
            label: access.label,
            daemonId: publisher.daemonId,
            daemonName: publisher.daemonName,
            registries: access.registryIds.flatMap(id => {
              const registry = known.get(id);
              return registry === undefined
                ? []
                : [{ registryId: id, name: registry.name, revision: registry.revision }];
            }),
            carriers: publisher.carriers,
            unlockExpiresAt: new Date(unlockEnds).toISOString(),
            passkeys: await deps.passkeys.passkeyCount(access.keyId),
          }),
        );
      },
    },
    {
      method: 'GET',
      path: '/v1/shared/registries/:registryId/manifest',
      needs: 'unlocked',
      handle: async context => {
        const registryId = requireRegistry(context, context.params.get('registryId'));
        const current = (await deps.registries.registries()).find(registry => registry.id === registryId);
        if (current === undefined) throw new ApiError(404, 'no such registry', 'registry_unknown');
        const { etag, held } = conditionalTag(context.request, `"${String(current.revision)}"`);
        if (held) return { status: 304, headers: new Map([['etag', etag]]), body: '' };
        const signed = await deps.registries.signedManifest(registryId);
        return jsonResponse(signed, 200, {
          etag: conditionalTag(context.request, `"${String(signed.manifest.revision)}"`).etag,
        });
      },
    },
    {
      // Before `:version`, which would otherwise take the word "versions" and answer 404.
      method: 'GET',
      path: '/v1/shared/registries/:registryId/items/:itemId/versions',
      needs: 'unlocked',
      handle: async context => {
        const registryId = requireRegistry(context, context.params.get('registryId'));
        const itemId = SharedRegistryItemIdSchema.safeParse(decodeParameter(context.params.get('itemId') ?? ''));
        if (!itemId.success) throw new ApiError(404, ITEM_NOT_OFFERED, 'item_unknown');
        // A plain read first, so an item this registry does not offer answers 404 whatever tag was sent, and a poll that
        // has nothing new never waits behind a write or signs anything.
        const revision = await asNotOffered(
          async () => await deps.registries.versionsRevision(registryId, itemId.data),
        );
        const { etag, held } = conditionalTag(context.request, `"${String(revision)}"`);
        if (held) return { status: 304, headers: new Map([['etag', etag]]), body: '' };
        const signed = await asNotOffered(async () => await deps.registries.signedVersions(registryId, itemId.data));
        return jsonResponse(signed, 200, {
          etag: conditionalTag(context.request, `"${String(signed.versions.revision)}"`).etag,
        });
      },
    },
    {
      method: 'GET',
      path: '/v1/shared/registries/:registryId/items/:itemId/:version',
      needs: 'unlocked',
      handle: async context => {
        const registryId = requireRegistry(context, context.params.get('registryId'));
        const itemId = SharedRegistryItemIdSchema.safeParse(decodeParameter(context.params.get('itemId') ?? ''));
        const version = context.params.get('version') ?? '';
        if (!itemId.success || !ITEM_VERSION.test(version)) throw new ApiError(404, ITEM_NOT_OFFERED, 'item_unknown');
        return jsonResponse(
          await asNotOffered(async () => await deps.registries.frozenItem(registryId, itemId.data, Number(version))),
        );
      },
    },
    { method: 'POST', path: '/v1/shared/redeem', needs: 'unlocked', handle: redeem },
    {
      method: 'DELETE',
      path: '/v1/shared/me/keys/self',
      needs: 'unlocked',
      handle: async ({ access, sessionId }) => {
        // This session carries the request, so it is not closed from under its own answer: the link concludes it.
        const unspare = deps.sessions.spare(sessionId);
        try {
          await deps.members.removeKey(access.memberId, access.keyId);
        } finally {
          unspare();
        }
        await record({
          event: 'registry.member.key-removed',
          actor: { kind: 'anonymous' },
          subject: access.memberId,
          outcome: 'succeeded',
          detail: { memberLabel: access.label, keyId: access.keyId, by: 'member' },
        });
        return { ...jsonResponse({ keyId: access.keyId }), endsSession: true };
      },
    },
  ];
}
