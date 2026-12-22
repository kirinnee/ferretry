import { ApiError, type ApiResponse, jsonResponse } from '@ferretry/kernel/contract';
import {
  AccountIdSchema,
  AnswerPasswordChangeRequestSchema,
  PasswordChangeAnswerSchema,
  PasswordChangeListSchema,
  PasswordChangeResultSchema,
  PendingActedSchema,
  RaisePasswordChangeRequestSchema,
  SetChangeUrlRequestSchema,
} from '../../../../contract/routes/index.ts';
import { PasswordChangeIdSchema } from '../../../../contract/wire.ts';
import { parseBody } from '../../http/body.ts';
import { ownerActorOf, type RouteContext } from '../../http/grants.ts';
import type { MountedRoute } from '../../http/routes.ts';
import type { PasswordChanges } from '../../change-password/service.ts';

/** The account store as these routes use it: the pending password and where the site changes one. Never a value. */
export interface PendingStore {
  promotePending(id: ReturnType<typeof AccountIdSchema.parse>): Promise<boolean>;
  discardPending(id: ReturnType<typeof AccountIdSchema.parse>): Promise<boolean>;
  setChangeUrl(id: ReturnType<typeof AccountIdSchema.parse>, changeUrl: string | null): Promise<void>;
}

/**
 * THE OWNER'S ROUTES FOR CHANGING A PASSWORD (W4-1b). Every one is a PERSON's route: a ferret's credential is refused `owner_only`
 * before anything is read, so a ferret can only ask through its `change_password` tool, which raises the one request.
 *
 * - `GET /v1/password-changes` and `POST /v1/password-changes/:id/answer`: the Requests modal's cards and the owner's ONE yes or no.
 * - `POST /v1/accounts/:id/password/change`: the owner's own ask. The call is the yes (it is behind their passkey), so no second card.
 * - `…/password/pending/promote` and `…/discard`: the owner's call on a new password that was typed but never proven (a change that
 *   did not finish). Promote is only right after the owner checked the site accepts it; neither returns a value.
 * - `PUT /v1/accounts/:id/change-url`: where the site changes a password, for a site with no `/.well-known/change-password`.
 */
export function passwordChangeRoutes(changes: PasswordChanges, store: PendingStore): readonly MountedRoute[] {
  const accountOf = (context: RouteContext) => {
    const id = AccountIdSchema.safeParse(context.params.get('id') ?? '');
    if (!id.success) throw new ApiError(400, 'the account in the path is not usable', 'bad_request');
    return id.data;
  };
  return [
    {
      method: 'GET',
      path: '/v1/password-changes',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'sees a password change');
        return jsonResponse(PasswordChangeListSchema.parse({ cards: changes.cards(), running: changes.running() }));
      },
    },
    {
      method: 'POST',
      path: '/v1/password-changes/:id/answer',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'answers a password change');
        const id = PasswordChangeIdSchema.safeParse(context.params.get('id') ?? '');
        if (!id.success) throw new ApiError(400, 'the request in the path is not usable', 'bad_request');
        const body = await parseBody(context.request, AnswerPasswordChangeRequestSchema);
        return jsonResponse(PasswordChangeAnswerSchema.parse(await changes.answer(id.data, body.choice)));
      },
    },
    {
      method: 'POST',
      path: '/v1/accounts/:id/password/change',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'changes a password');
        const id = accountOf(context);
        const body = await parseBody(context.request, RaisePasswordChangeRequestSchema);
        return jsonResponse(PasswordChangeResultSchema.parse(await changes.start(body.ferret, id, body.host)));
      },
    },
    {
      method: 'POST',
      path: '/v1/accounts/:id/password/pending/promote',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'makes a pending password current');
        return jsonResponse(PendingActedSchema.parse({ acted: await store.promotePending(accountOf(context)) }));
      },
    },
    {
      method: 'POST',
      path: '/v1/accounts/:id/password/pending/discard',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'discards a pending password');
        return jsonResponse(PendingActedSchema.parse({ acted: await store.discardPending(accountOf(context)) }));
      },
    },
    {
      method: 'PUT',
      path: '/v1/accounts/:id/change-url',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'records where a site changes a password');
        const id = accountOf(context);
        const body = await parseBody(context.request, SetChangeUrlRequestSchema);
        await store.setChangeUrl(id, body.changeUrl);
        return jsonResponse({ ok: true });
      },
    },
  ];
}
