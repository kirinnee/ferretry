import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import { auditKind } from '@ferretry/core-gate/contract';
import {
  decodeParameter,
  ApiError,
  type CallContext,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_CODES,
  GitAccountIdSchema,
  GitProviderSchema,
  GitAccountListSchema,
  GitAccountRemovedSchema,
  GitDeviceFlowSchema,
  GitDeviceFlowStatusSchema,
  GitFlowIdSchema,
  GitConnectRequestSchema,
  GitTokenConnectedSchema,
  GitTokenRequestSchema,
  type GitProvider,
} from '../contract/index.ts';
import type { DeviceFlows } from './lib/device-flow.ts';
import type { GitAccountsService } from './lib/service.ts';
import type { TokenConnect } from './lib/token-connect.ts';

/** A typed token is a page of text at most; anything longer is not one. */
const TOKEN_BODY_BYTES = 2048;

/** The provider a route names, or a 404: only a provider in `GIT_PROVIDERS` has a sign-in. */
function providerOf(call: CallContext): GitProvider {
  const provider = GitProviderSchema.safeParse(decodeParameter(call.params.get('provider') ?? ''));
  if (!provider.success) throw new ApiError(404, 'no such Git provider', GIT_ACCOUNT_CODES.unknownProvider);
  return provider.data;
}

function flowIdOf(call: CallContext): string {
  const id = GitFlowIdSchema.safeParse(decodeParameter(call.params.get('flowId') ?? ''));
  if (!id.success) throw new ApiError(404, 'no such sign-in is open', GIT_ACCOUNT_CODES.unknownFlow);
  return id.data;
}

/** Who the log says connected the account: from the credential admission derived, never from the request. */
export function actorOf(call: CallContext): AuditActor {
  const credential = (call as { credential?: { tokenClass: string; principal?: { holder: string } } }).credential;
  if (credential === undefined) return { kind: 'anonymous' };
  if (credential.tokenClass === 'device' && credential.principal !== undefined)
    return { kind: 'device', deviceId: credential.principal.holder };
  return credential.tokenClass === 'warden' ? { kind: 'warden' } : { kind: 'host' };
}

export function gitAccountRoutes(
  flows: DeviceFlows,
  accounts: GitAccountsService,
  tokens: TokenConnect,
  record: (draft: AuditDraft) => Promise<void>,
  /** Said once per connect, after the account is stored: the project keys follow it. */
  onConnected: (id: string) => void = () => undefined,
) {
  return {
    'POST /v1/git-accounts/:provider/device': async (call: CallContext) => {
      const provider = providerOf(call);
      let value: unknown;
      try {
        const text = await call.request.text(1024);
        value = text === '' ? {} : JSON.parse(text);
      } catch {
        throw new ApiError(400, 'a connect request names a signing format', GIT_ACCOUNT_CODES.invalidRequest);
      }
      const parsed = GitConnectRequestSchema.safeParse(value);
      if (!parsed.success) throw new ApiError(400, 'a signing format is ssh or gpg', GIT_ACCOUNT_CODES.invalidRequest);
      return jsonResponse(
        GitDeviceFlowSchema.parse(
          await flows.start(
            provider,
            parsed.data.signingFormat,
            parsed.data.expectedLogin,
            parsed.data.webhooks === true,
          ),
        ),
      );
    },
    'GET /v1/git-accounts/:provider/device/:flowId': async (call: CallContext) => {
      providerOf(call);
      const flowId = flowIdOf(call);
      const status = GitDeviceFlowStatusSchema.parse(await flows.poll(flowId));
      // Recorded once per connect (the first poll that sees it done takes it), with the ACCOUNT id as the subject.
      const connected = status.status === 'done' ? flows.takeConnected(flowId) : undefined;
      if (connected !== undefined) {
        await record({
          event: auditKind(GIT_ACCOUNT_AUDIT.added),
          actor: actorOf(call),
          subject: connected,
          outcome: 'succeeded',
        }).catch(() => undefined);
        onConnected(connected);
      }
      return jsonResponse(status);
    },
    'POST /v1/git-accounts/:provider/token': async (call: CallContext) => {
      const provider = providerOf(call);
      let value: unknown;
      try {
        value = JSON.parse(await call.request.text(TOKEN_BODY_BYTES));
      } catch {
        // Nothing of the body is repeated: it may hold the token.
        throw new ApiError(400, 'send the token as JSON: { "token": "…" }', GIT_ACCOUNT_CODES.invalidRequest);
      }
      const parsed = GitTokenRequestSchema.safeParse(value);
      if (!parsed.success)
        throw new ApiError(
          400,
          'a token connect sends a token, and replace when asked',
          GIT_ACCOUNT_CODES.invalidRequest,
        );
      const connected = await tokens.connect(
        provider,
        parsed.data.token,
        parsed.data.replace,
        parsed.data.expectedLogin,
      );
      // The audit line names the account only: never the token, its scopes or the request.
      await record({
        event: auditKind(GIT_ACCOUNT_AUDIT.added),
        actor: actorOf(call),
        subject: connected.accountId,
        outcome: 'succeeded',
      }).catch(() => undefined);
      onConnected(connected.accountId);
      return jsonResponse(GitTokenConnectedSchema.parse(connected));
    },
    'GET /v1/git-accounts': async () => jsonResponse(GitAccountListSchema.parse(await accounts.list())),
    'DELETE /v1/git-accounts/:id': async (call: CallContext) => {
      const id = GitAccountIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
      if (!id.success) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
      return jsonResponse(GitAccountRemovedSchema.parse(await accounts.remove(id.data)));
    },
  } satisfies Record<string, RouteHandler>;
}
