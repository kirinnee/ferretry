import type { AuditDraft } from '@ferretry/core-gate/contract';
import { auditKind } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  BackupRestoreAnswerSchema,
  BackupRestoreOfferSchema,
  BackupRestoreRequestSchema,
  BackupStatusSchema,
  BackupSwitchAnswerSchema,
  BackupSwitchRequestSchema,
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_CODES,
  GitAccountIdSchema,
  GitLoginSchema,
} from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { BackupService } from './service.ts';

function accountOf(call: CallContext) {
  const id = GitAccountIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
  if (!id.success) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
  return id.data;
}

async function bodyOf(call: CallContext): Promise<unknown> {
  try {
    const text = await call.request.text(16 * 1024);
    return text === '' ? {} : JSON.parse(text);
  } catch {
    throw new ApiError(400, 'the request body is not JSON', GIT_ACCOUNT_CODES.invalidRequest);
  }
}

/**
 * `GET /v1/git-accounts/:id/backup` (owners, switches, last backup), `PUT /v1/git-accounts/:id/backup/:owner` (the switch: a
 * person's act), `GET …/backup/restore` (the backups found, offered on a machine that has none of their projects) and
 * `POST …/backup/restore` (bring chosen projects back). No answer carries a token or a file's content.
 */
export function backupRoutes(service: BackupService, record: (draft: AuditDraft) => Promise<void>) {
  return {
    'GET /v1/git-accounts/:id/backup': async (call: CallContext) =>
      jsonResponse(BackupStatusSchema.parse(await service.status(accountOf(call)))),
    'PUT /v1/git-accounts/:id/backup/:owner': async (call: CallContext) => {
      const id = accountOf(call);
      const owner = GitLoginSchema.safeParse(decodeParameter(call.params.get('owner') ?? ''));
      if (!owner.success) throw new ApiError(404, 'no such owner', GIT_ACCOUNT_CODES.invalidRequest);
      const request = BackupSwitchRequestSchema.safeParse(await bodyOf(call));
      if (!request.success)
        throw new ApiError(400, 'a backup switch is { enabled: true | false }', GIT_ACCOUNT_CODES.invalidRequest);
      const answer = await service.setEnabled(id, owner.data, request.data.enabled);
      await record({
        event: auditKind(request.data.enabled ? GIT_ACCOUNT_AUDIT.backupOn : GIT_ACCOUNT_AUDIT.backupOff),
        actor: actorOf(call),
        subject: id,
        outcome: 'succeeded',
        detail: { owner: owner.data },
      }).catch(() => undefined);
      return jsonResponse(BackupSwitchAnswerSchema.parse(answer));
    },
    'GET /v1/git-accounts/:id/backup/restore': async (call: CallContext) =>
      jsonResponse(BackupRestoreOfferSchema.parse(await service.offers(accountOf(call)))),
    'POST /v1/git-accounts/:id/backup/restore': async (call: CallContext) => {
      const id = accountOf(call);
      const request = BackupRestoreRequestSchema.safeParse(await bodyOf(call));
      if (!request.success)
        throw new ApiError(400, 'a restore names an owner and project ids', GIT_ACCOUNT_CODES.invalidRequest);
      const answer = await service.restore(id, request.data.owner, request.data.ids);
      await record({
        event: auditKind(GIT_ACCOUNT_AUDIT.backupRestored),
        actor: actorOf(call),
        subject: id,
        outcome: 'succeeded',
        detail: { owner: request.data.owner, restored: String(answer.restored.length) },
      }).catch(() => undefined);
      return jsonResponse(BackupRestoreAnswerSchema.parse(answer));
    },
  } satisfies Record<string, RouteHandler>;
}
