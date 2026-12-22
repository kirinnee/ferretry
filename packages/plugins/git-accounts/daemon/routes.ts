import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import { auditKind } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import {
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_CODES,
  type GitAccountId,
  GitAccountEndpoints,
  GitAccountIdSchema,
  GitFlowIdSchema,
  type GitProvider,
  GitProviderSchema,
} from '../contract/index.ts';
import type { DeviceFlows } from './lib/device-flow.ts';
import type { GitAccountsService } from './lib/service.ts';
import type { TokenConnect } from './lib/token-connect.ts';

/** The provider a route names, or a 404: only a provider in `GIT_PROVIDERS` has a sign-in. */
function providerOf(name: string): GitProvider {
  const provider = GitProviderSchema.safeParse(name);
  if (!provider.success) throw new ApiError(404, 'no such Git provider', GIT_ACCOUNT_CODES.unknownProvider);
  return provider.data;
}

/** The account a route names, or a 404. */
export function accountOf(name: string): GitAccountId {
  const id = GitAccountIdSchema.safeParse(name);
  if (!id.success) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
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
  return serveEndpoints(GitAccountEndpoints, {
    startFlow: async ({ params, body }) =>
      await flows.start(providerOf(params.provider), body.signingFormat, body.expectedLogin, body.webhooks === true),
    pollFlow: async ({ call, params }) => {
      providerOf(params.provider);
      const flowId = GitFlowIdSchema.safeParse(params.flowId);
      if (!flowId.success) throw new ApiError(404, 'no such sign-in is open', GIT_ACCOUNT_CODES.unknownFlow);
      const status = await flows.poll(flowId.data);
      // Recorded once per connect (the first poll that sees it done takes it), with the ACCOUNT id as the subject.
      const connected = status.status === 'done' ? flows.takeConnected(flowId.data) : undefined;
      if (connected !== undefined) {
        await record({
          event: auditKind(GIT_ACCOUNT_AUDIT.added),
          actor: actorOf(call),
          subject: connected,
          outcome: 'succeeded',
        }).catch(() => undefined);
        onConnected(connected);
      }
      return status;
    },
    connectToken: async ({ call, params, body }) => {
      const connected = await tokens.connect(providerOf(params.provider), body.token, body.replace, body.expectedLogin);
      // The audit line names the account only: never the token, its scopes or the request.
      await record({
        event: auditKind(GIT_ACCOUNT_AUDIT.added),
        actor: actorOf(call),
        subject: connected.accountId,
        outcome: 'succeeded',
      }).catch(() => undefined);
      onConnected(connected.accountId);
      return connected;
    },
    list: async () => [...(await accounts.list())],
    remove: async ({ params }) => await accounts.remove(accountOf(params.id)),
  });
}
