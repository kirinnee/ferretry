import type { AuditDraft } from '@ferretry/core-gate/contract';
import { auditKind, grantRefusalCode, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import {
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_CAPS,
  GIT_ACCOUNT_CODES,
  GitBackupEndpoints,
  GitLoginSchema,
} from '../../../contract/index.ts';
import { accountOf, actorOf } from '../../routes.ts';
import type { BackupService } from './service.ts';

/**
 * A restore registers projects and links accounts: the route's own demand is `filesystem.configure` (what the projects routes
 * ask for the same two acts); this is the SECOND grant, `fleet.configure`, the account's. A call with no standing is refused.
 */
function requireBackupGrant(call: CallContext): void {
  if (call.governance === undefined)
    throw new ApiError(
      503,
      'this daemon cannot decide fleet.configure for a restore',
      GIT_ACCOUNT_CODES.invalidRequest,
    );
  const decision = call.governance.decide(GIT_ACCOUNT_CAPS.backup);
  if (decision.allowed) {
    if (decision.steppedUp === true) call.spendStepUp?.();
    return;
  }
  const stepUp = decision.refusal === 'step-up-required';
  throw new ApiError(
    403,
    'restoring from a backup needs fleet.configure',
    stepUp ? STEP_UP_REQUIRED_CODE : grantRefusalCode(decision.refusal),
    undefined,
    stepUp ? { demand: GIT_ACCOUNT_CAPS.backup } : undefined,
  );
}

/**
 * `GET /v1/git-accounts/:id/backup` (owners, switches, last backup), `PUT /v1/git-accounts/:id/backup/:owner` (the switch: a
 * person's act), `GET …/backup/restore` (the backups found, offered on a machine that has none of their projects) and
 * `POST …/backup/restore` (bring chosen projects back). No answer carries a token or a file's content.
 */
export function backupRoutes(service: BackupService, record: (draft: AuditDraft) => Promise<void>) {
  return serveEndpoints(GitBackupEndpoints, {
    status: async ({ params }) => await service.status(accountOf(params.id)),
    setEnabled: async ({ call, params, body }) => {
      const id = accountOf(params.id);
      const owner = GitLoginSchema.safeParse(params.owner);
      if (!owner.success) throw new ApiError(404, 'no such owner', GIT_ACCOUNT_CODES.invalidRequest);
      const answer = await service.setEnabled(id, owner.data, body.enabled);
      await record({
        event: auditKind(body.enabled ? GIT_ACCOUNT_AUDIT.backupOn : GIT_ACCOUNT_AUDIT.backupOff),
        actor: actorOf(call),
        subject: id,
        outcome: 'succeeded',
        detail: { owner: owner.data },
      }).catch(() => undefined);
      return answer;
    },
    offers: async ({ params }) => await service.offers(accountOf(params.id)),
    restore: async ({ call, params, body }) => {
      const id = accountOf(params.id);
      requireBackupGrant(call);
      const actor = actorOf(call);
      // The same two records POST /v1/projects and PUT /v1/projects/:id/accounts leave, one per project, by the id it has HERE.
      const said = (event: string) => async (project: string) =>
        await record({ event: auditKind(event), actor, subject: project, outcome: 'succeeded' }).catch(() => undefined);
      const answer = await service.restore(id, body.owner, body.ids, {
        registered: said('project.registered'),
        accountsChanged: said('project.accounts-changed'),
      });
      await record({
        event: auditKind(GIT_ACCOUNT_AUDIT.backupRestored),
        actor,
        subject: id,
        outcome: 'succeeded',
        detail: { owner: body.owner, restored: String(answer.restored.length) },
      }).catch(() => undefined);
      return answer;
    },
  });
}
