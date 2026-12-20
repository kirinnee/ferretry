import { ApiError, type ApiResponse, jsonResponse } from '@ferretry/kernel/contract';
import {
  type CopySaveList,
  CopySaveListSchema,
  type CopySaveView,
  CopySaveViewSchema,
  SaveCopyRequestSchema,
} from '../../../../contract/routes/index.ts';
import { CopySaveIdSchema } from '../../../../contract/index.ts';
import { SecureCopyError } from '../../secure-copy/errors.ts';
import type { CopyAccountSaves } from '../../secure-copy/account-saves.ts';
import { type RouteContext, ownerActorOf, refusedAccountNames } from '../../http/grants.ts';
import { parseBody } from '../../http/body.ts';
import type { MountedRoute } from '../../http/routes.ts';

/**
 * THE OWNER'S ROUTES FOR A COPY SAVED ONTO AN ACCOUNT (docs/secure-copy.md, "Onto an account"): the saves waiting, and the
 * owner's Save or Decline.
 *
 * - EVERY ROUTE IS A PERSON'S (`caller: 'person'` in the manifest, and {@link ownerActorOf} again here): a ferret raises a
 *   save and can never commit one.
 * - NOTHING HERE CARRIES A VALUE: the answer has no field for one, only where it would go and whether it replaces a field.
 * - WITHOUT `secrets.use` the account's name is left out (the card still names the host and field).
 */
const STATUS: Readonly<Record<SecureCopyError['code'], number>> = {
  bad_request: 400,
  not_found: 404,
  conflict: 409,
  forbidden: 403,
  capacity: 429,
  unavailable: 503,
  upstream_failed: 502,
  taken_over: 409,
};

function answered(error: unknown): never {
  if (error instanceof SecureCopyError) throw new ApiError(STATUS[error.code], error.message, error.code);
  throw error;
}

function idOf(context: RouteContext): string {
  const parsed = CopySaveIdSchema.safeParse(context.params.get('saveId') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the save id in the path is not usable', 'bad_request');
  return parsed.data;
}

const nameless = (view: CopySaveView): CopySaveView => {
  const { id: _id, ...account } = view.account;
  return {
    ...view,
    account: { ...account, label: 'an account' },
    choices: { accounts: [], canCreate: view.choices.canCreate },
  };
};

export function copySaveRoutes(saves: CopyAccountSaves): readonly MountedRoute[] {
  const shown = (context: RouteContext, view: CopySaveView): CopySaveView =>
    CopySaveViewSchema.parse(
      refusedAccountNames(context, 'read the account a copy would be saved on') === undefined ? view : nameless(view),
    );
  const owner = (context: RouteContext): void => {
    ownerActorOf(context, 'sees or answers a copy save');
  };
  return [
    {
      method: 'GET',
      path: '/v1/copy-saves',
      handle: async (context): Promise<ApiResponse> => {
        owner(context);
        const body: CopySaveList = CopySaveListSchema.parse({
          saves: (await saves.list()).map(each => shown(context, each)),
        });
        return jsonResponse(body);
      },
    },
    {
      method: 'GET',
      path: '/v1/copy-saves/:saveId',
      handle: async (context): Promise<ApiResponse> => {
        owner(context);
        const view = await saves.find(idOf(context));
        if (view === undefined) throw new ApiError(404, 'there is no such save waiting', 'not_found');
        return jsonResponse(shown(context, view));
      },
    },
    {
      method: 'POST',
      path: '/v1/copy-saves/:saveId/save',
      handle: async (context): Promise<ApiResponse> => {
        owner(context);
        const choice = await parseBody(context.request, SaveCopyRequestSchema);
        return jsonResponse(shown(context, await saves.save(idOf(context), choice).catch(answered)));
      },
    },
    {
      method: 'POST',
      path: '/v1/copy-saves/:saveId/decline',
      handle: async (context): Promise<ApiResponse> => {
        owner(context);
        return jsonResponse(shown(context, await saves.decline(idOf(context)).catch(answered)));
      },
    },
  ];
}
