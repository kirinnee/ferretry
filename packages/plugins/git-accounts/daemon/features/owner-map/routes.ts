import { type AuditDraft, auditKind } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_CODES,
  OwnerProposalIdSchema,
  OwnerProposalRequestSchema,
  OwnerProposalSchema,
} from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { OwnerProposals } from './proposals.ts';

const REQUEST_MAX_BYTES = 64 * 1024;

export function ownerMapRoutes(proposals: OwnerProposals, record: (draft: AuditDraft) => Promise<void>) {
  return {
    'POST /v1/git-accounts/owner-map/proposals': async (call: CallContext) => {
      let value: unknown;
      try {
        value = JSON.parse(await call.request.text(REQUEST_MAX_BYTES));
      } catch {
        throw new ApiError(400, 'an owner check names the repositories to read', GIT_ACCOUNT_CODES.invalidRequest);
      }
      const parsed = OwnerProposalRequestSchema.safeParse(value);
      if (!parsed.success)
        throw new ApiError(
          400,
          'an owner check names repositories as owner, name and an optional SSH host',
          GIT_ACCOUNT_CODES.invalidRequest,
        );
      const { proposal } = proposals.start(parsed.data);
      await record({
        event: auditKind(GIT_ACCOUNT_AUDIT.ownerProposal),
        actor: actorOf(call),
        subject: proposal.id,
        outcome: 'succeeded',
        detail: { hosts: proposal.checks.length },
      }).catch(() => undefined);
      return jsonResponse(OwnerProposalSchema.parse(proposal));
    },
    'GET /v1/git-accounts/owner-map/proposals/:id': async (call: CallContext) => {
      const id = OwnerProposalIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
      if (!id.success) throw new ApiError(404, 'no such owner check', GIT_ACCOUNT_CODES.unknownProposal);
      return jsonResponse(OwnerProposalSchema.parse(proposals.get(id.data)));
    },
  } satisfies Record<string, RouteHandler>;
}
