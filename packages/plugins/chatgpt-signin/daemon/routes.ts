import type { AuthenticatedCredential } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { mayReadEmail } from '@ferretry/plugin-logins/contract';

type Call = Parameters<RouteHandler>[0];
import {
  CHATGPT_TOKEN_BODY_BYTES,
  CHATGPT_TOKEN_CODES,
  LoginNameSchema,
  RenewAnswerSchema,
  RenewRequestSchema,
  SignInPasteSchema,
  SignInStartSchema,
} from '../contract/index.ts';
import { parseBody } from './lib/body.ts';
import { type FerretChatgptTokens, RenewRefusal } from './lib/ferret-token.ts';
import type { AuditBy } from './lib/ports.ts';
import type { ChatgptSignIn } from './lib/service.ts';

/** The ferret the credential on this call belongs to. ONLY a ferret's own session credential counts. */
const credentialFerret = (call: CallContext & { readonly credential?: AuthenticatedCredential }): string | undefined =>
  call.credential?.tokenClass === 'ferret' ? call.credential.ferret : undefined;

/** Who the audit log names for this caller, from the credential admission derived (the same mapping Gate's own records use). */
export const auditByOf = (call: { readonly credential?: AuthenticatedCredential }): AuditBy => {
  const credential = call.credential;
  if (credential === undefined) return { kind: 'anonymous' };
  switch (credential.tokenClass) {
    case 'device':
      return { kind: 'device', deviceId: credential.principal.holder };
    case 'warden':
      return { kind: 'warden' };
    case 'connector':
      return { kind: 'connector' };
    default:
      return { kind: 'host' };
  }
};

const param = (call: CallContext, name: string): string => {
  const value = decodeParameter(call.params.get(name) ?? '');
  if (value === undefined || value === '')
    throw new ApiError(400, `the ${name} in the path is not usable`, 'invalid_path');
  return value;
};

const loginParam = (call: CallContext): string => {
  const parsed = LoginNameSchema.safeParse(param(call, 'login'));
  if (!parsed.success) throw new ApiError(400, 'the login in the path is not a login name', 'invalid_login');
  return parsed.data;
};

export interface ChatgptRouteDeps {
  readonly service: ChatgptSignIn;
  readonly tokens: Pick<FerretChatgptTokens, 'token'>;
  /** A login that is a `chatgpt` login here, or may become one: a name no OTHER kind of login holds. Never an API-key, proxy or harness login. */
  readonly known: (login: string) => Promise<boolean>;
  readonly changed: (login: string) => void;
}

export function chatgptRoutes(deps: ChatgptRouteDeps) {
  const { service } = deps;
  return {
    'POST /v1/chatgpt-signin/sign-in': async (call: Call) => {
      const request = await parseBody(call.request, SignInStartSchema);
      if (!(await deps.known(request.login)))
        throw new ApiError(
          409,
          'That name belongs to another kind of login (a key, a proxy or a different sign-in); use a new name for the ChatGPT login.',
          'not_a_chatgpt_login',
        );
      try {
        return jsonResponse(await service.start(request.login));
      } catch (error) {
        if (error instanceof RangeError) throw new ApiError(429, error.message, 'too_many_sign_ins');
        throw error;
      }
    },
    'GET /v1/chatgpt-signin/sign-in/:flowId': async (call: Call) => {
      const state = service.flow(param(call, 'flowId'));
      if (state === undefined)
        throw new ApiError(404, 'There is no such sign-in (it may have expired).', 'unknown_flow');
      return jsonResponse(state);
    },
    'POST /v1/chatgpt-signin/sign-in/:flowId': async (call: Call) => {
      const request = await parseBody(call.request, SignInPasteSchema);
      const state = await service.paste(param(call, 'flowId'), request.address, auditByOf(call));
      if (state === undefined)
        throw new ApiError(404, 'There is no such sign-in (it may have expired).', 'unknown_flow');
      if (state.state === 'done') deps.changed(state.login);
      return jsonResponse(state);
    },
    'DELETE /v1/chatgpt-signin/sign-in/:flowId': async (call: Call) => {
      if (!service.cancel(param(call, 'flowId'))) throw new ApiError(404, 'There is no such sign-in.', 'unknown_flow');
      return jsonResponse({ cancelled: true });
    },
    // The address is the owner's and a device's with fleet.configure (Logins' `mayReadEmail`); a limited device or a ferret is told the rest.
    'GET /v1/chatgpt-signin/logins/:login': async (call: Call) => {
      const { email, ...status } = await service.status(loginParam(call));
      return jsonResponse(mayReadEmail(call as never) && email !== undefined ? { ...status, email } : status);
    },
    'POST /v1/chatgpt-signin/logins/:login/sign-out': async (call: Call) => {
      const login = loginParam(call);
      const out = await service.signOut(login, auditByOf(call));
      if (out === undefined) throw new ApiError(404, 'That login has no ChatGPT sign-in.', 'unknown_login');
      deps.changed(login);
      return jsonResponse({ login, ...out });
    },
    'POST /v1/chatgpt-signin/logins/:login/welcome-seen': async (call: Call) => {
      await service.welcomeSeen(loginParam(call));
      return jsonResponse({ seen: true });
    },
    /**
     * The one sanctioned read of an access token (docs/secrets.md › The one exception): governed as `secrets.use`, and then
     * ONLY the ferret itself: a person, a device, the warden, the admin token and another ferret all get a 403.
     */
    'POST /v1/ferrets/:ferretId/chatgpt/token': async (call: Call) => {
      const id = param(call, 'ferretId');
      if (credentialFerret(call) !== id)
        throw new ApiError(
          403,
          'only the ferret itself may ask for its ChatGPT sign-in token; a person signs in through Ferretry instead',
          CHATGPT_TOKEN_CODES.notThisFerret,
        );
      await parseBody(call.request, RenewRequestSchema, CHATGPT_TOKEN_BODY_BYTES);
      try {
        return jsonResponse(RenewAnswerSchema.parse(await deps.tokens.token(id)));
      } catch (error) {
        if (error instanceof RenewRefusal) throw new ApiError(error.status, error.message, error.code);
        throw error;
      }
    },
  };
}
