/**
 * The two routes of the Claude 1-year token login.
 *
 * `fleet.configure` behind the passkey step-up, NOT a second gate (the manifest declares both): as with the harness
 * sign-in, the concrete remote risk is account substitution — a caller who can forward a code binds this machine to an
 * account THEY control. The code travels in a BODY (a query reaches every proxy log), goes to the child and is kept
 * nowhere; the token is never in an answer, and the answers are the shared strict schemas.
 */
import { ApiError, decodeParameter, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import {
  LoginTokenCodeRequestSchema,
  LoginTokenCodeResponseSchema,
  LoginTokenStartResponseSchema,
} from '../../../contract/index.ts';
import { parseBody } from '../routes/body.ts';
import { TokenLoginRefusal, type TokenLoginService } from './service.ts';

export type TokenLoginSubsystem = Pick<TokenLoginService, 'start' | 'submitCode'>;

const loginId = (params: ReadonlyMap<string, string>): string => {
  const id = decodeParameter(params.get('loginId') ?? '') ?? '';
  if (id === '') throw new ApiError(400, 'the login id in the path is not usable', 'bad_request');
  return id;
};

/** 409 for every refusal, branched on the CODE, as the harness sign-in does. */
async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TokenLoginRefusal) throw new ApiError(409, error.message, `token_login_${error.code}`);
    throw error;
  }
}

export function tokenRoutes(subsystem: TokenLoginSubsystem) {
  return {
    'POST /v1/logins/:loginId/token/start': (async call => {
      // An empty body: a client may send `{}`; nothing in it is read.
      const id = loginId(call.params);
      return jsonResponse(LoginTokenStartResponseSchema.parse(await refusing(() => subsystem.start(id))));
    }) satisfies RouteHandler,
    'POST /v1/logins/:loginId/token/code': (async call => {
      const id = loginId(call.params);
      const body = await parseBody(call.request, LoginTokenCodeRequestSchema);
      return jsonResponse(
        LoginTokenCodeResponseSchema.parse(await refusing(() => subsystem.submitCode(id, body.code))),
      );
    }) satisfies RouteHandler,
  };
}
