import { ApiError, type ApiResponse, jsonResponse } from '@ferretry/kernel/contract';
import {
  AnswerSignInStopRequestSchema,
  SignInStopAnswerSchema,
  SignInStopListSchema,
} from '../../../../contract/routes/index.ts';
import { SignInStopIdSchema } from '../../../../contract/wire.ts';
import { parseBody } from '../../http/body.ts';
import { ownerActorOf, type RouteContext } from '../../http/grants.ts';
import type { MountedRoute } from '../../http/routes.ts';
import type { SignInStops } from '../../sign-in-stop/service.ts';

/**
 * THE OWNER'S ROUTES FOR A STOPPED SIGN-IN (W1-17, docs/input-requests.md "A stopped sign-in shows a picture"): read the
 * requests the Requests modal draws (each with the machine's masked picture of its window), and answer one. Both are
 * `secrets.use` person routes: a ferret's credential is refused `owner_only` before anything is read, and a card names an
 * account and shows a window, so a caller without the secrets permission sees none.
 *
 * - THE ANSWER IS A CHOICE, NEVER A VALUE: `finish` hands the machine's window to the owner and the machine re-checks
 *   signed-in afterwards; `stop` closes the window and tells the ferret. Neither types, presses or signs in here.
 * - A request that settled (answered, expired, the ferret ended, a restart) answers `no-request`: nothing happens twice.
 */
export function signInStopRoutes(stops: SignInStops): readonly MountedRoute[] {
  return [
    {
      method: 'GET',
      path: '/v1/sign-in-stops',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'sees a stopped sign-in');
        return jsonResponse(SignInStopListSchema.parse({ cards: stops.cards() }));
      },
    },
    {
      method: 'POST',
      path: '/v1/sign-in-stops/:id/answer',
      handle: async (context: RouteContext): Promise<ApiResponse> => {
        ownerActorOf(context, 'answers a stopped sign-in');
        const id = SignInStopIdSchema.safeParse(context.params.get('id') ?? '');
        if (!id.success) throw new ApiError(400, 'the request in the path is not usable', 'bad_request');
        const body = await parseBody(context.request, AnswerSignInStopRequestSchema);
        return jsonResponse(SignInStopAnswerSchema.parse(await stops.answer(id.data, body.choice)));
      },
    },
  ];
}
