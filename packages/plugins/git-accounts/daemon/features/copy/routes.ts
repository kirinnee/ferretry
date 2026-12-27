import type { AuditDraft } from '@ferretry/core-gate/contract';
import { auditKind, grantRefusalCode, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, type CapabilityDemand } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { filesystemUse, outsideHomeGate } from '@ferretry/plugin-projects/contract';
import { GIT_ACCOUNT_AUDIT, GIT_ACCOUNT_CAPS, GIT_ACCOUNT_CODES, GitCopyEndpoints } from '../../../contract/index.ts';
import { accountOf, actorOf } from '../../routes.ts';
import type { CopyService } from './service.ts';

/** A second right a route asks for in its handler (the manifest names one): refused with the step-up the gate asks, or with a sentence. */
function require(call: CallContext, demand: CapabilityDemand, words: string): void {
  if (call.governance === undefined)
    throw new ApiError(503, 'This daemon cannot decide who may do this.', GIT_ACCOUNT_CODES.invalidRequest);
  const decision = call.governance.decide(demand);
  if (decision.allowed) {
    if (decision.steppedUp === true) call.spendStepUp?.();
    return;
  }
  const stepUp = decision.refusal === 'step-up-required';
  throw new ApiError(
    403,
    words,
    stepUp ? STEP_UP_REQUIRED_CODE : grantRefusalCode(decision.refusal),
    undefined,
    stepUp ? { demand } : undefined,
  );
}

/**
 * The copy routes (a PERSON's, never stored). Placement and the reads ask the account list's right (`secrets.use`, the manifest's) AND the
 * folder explorer's (`filesystem.use`; outside the home `filesystem.configure`, asked once through `outsideHomeGate`). The press's route
 * demand is `filesystem.configure` (what a clone and `PUT /v1/projects/:id/accounts` ask); here it also asks `secrets.use` BEFORE anything
 * is linked. A cancel ends one's own press and asks only the account's right.
 */
export function copyRoutes(service: CopyService, record: (draft: AuditDraft) => Promise<void>) {
  const folders = (call: CallContext): (() => Promise<void>) => {
    require(call, filesystemUse, 'Looking at a folder needs filesystem.use.');
    return outsideHomeGate(call);
  };
  return serveEndpoints(GitCopyEndpoints, {
    placement: async ({ call, params, body }) => await service.placement(accountOf(params.id), body, folders(call)),
    copy: async ({ call, params, body }) => {
      const id = accountOf(params.id);
      require(call, GIT_ACCOUNT_CAPS.list, 'Using a GitHub account needs secrets.use.');
      const answer = await service.copy(id, body, folders(call));
      await record({
        event: auditKind(GIT_ACCOUNT_AUDIT.repositoriesCopy),
        actor: actorOf(call),
        subject: id,
        outcome: 'succeeded',
        detail: { project: body.project ?? '', count: String(body.ids.length) },
      }).catch(() => undefined);
      return answer;
    },
    read: async ({ call, params }) => await service.read(accountOf(params.id), params.project, folders(call)),
    cancel: async ({ call, params }) => {
      const id = accountOf(params.id);
      const job = await service.cancel(id, params.job);
      await record({
        event: auditKind(GIT_ACCOUNT_AUDIT.repositoriesCopyCancelled),
        actor: actorOf(call),
        subject: id,
        outcome: 'succeeded',
      }).catch(() => undefined);
      return job;
    },
  });
}
