import { type AuditActor, type AuditDraft } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type Log,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  PROJECT_WORKTREE_REMOVED_AUDIT,
  ProjectIdSchema,
  RemoveProjectRequestSchema,
} from '../../../contract/index.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectRemoval } from './service.ts';

const idOf = (raw: string | undefined) => {
  const id = ProjectIdSchema.safeParse(decodeParameter(raw ?? ''));
  if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
  return id.data;
};

/** `GET /v1/projects/:id/removal`: every worktree deleting the project would take, with what each would lose. */
export const removalPreviewRoute =
  (removal: ProjectRemoval): RouteHandler =>
  async call => {
    const preview = await removal.preview(idOf(call.params.get('id')));
    if (preview === undefined) throw new ApiError(404, 'no such project', 'not-found');
    return jsonResponse(preview);
  };

/** Who the log says removed it: from the credential admission derived, never from the request. */
function actorOf(call: CallContext): AuditActor {
  const credential = (call as { credential?: { tokenClass: string; principal?: { holder: string } } }).credential;
  if (credential === undefined) return { kind: 'anonymous' };
  if (credential.tokenClass === 'device' && credential.principal !== undefined)
    return { kind: 'device', deviceId: credential.principal.holder };
  return credential.tokenClass === 'warden' ? { kind: 'warden' } : { kind: 'host' };
}

/** One audit line is one line of text: a path is cut from the front and stripped of anything that is not printable. */
const auditText = (value: string): string =>
  [...value]
    .filter(character => !/[\p{Cc}\p{Cf}]/u.test(character))
    .join('')
    .slice(-160);

export interface RemoveRouteDeps {
  /** Gate's audit door, or nothing when Gate is not there. */
  readonly record: () => ((draft: AuditDraft) => Promise<void>) | undefined;
  readonly log: Pick<Log, 'error'>;
}

/**
 * `DELETE /v1/projects/:id` `{ worktrees: 'remove' | 'keep', accept? }`: forgets a project, taking its worktrees first when
 * asked. No body is `keep`, which destroys nothing. The folder itself is left alone either way. Each worktree that goes is
 * written to the audit log (names and ids only) as it goes.
 */
export const removeRoute =
  (removal: ProjectRemoval, deps: RemoveRouteDeps): RouteHandler =>
  async call => {
    const id = idOf(call.params.get('id'));
    const request = await parseBody(call.request, RemoveProjectRequestSchema, { worktrees: 'keep' });
    const answer = await removal.remove(id, request, async worktree => {
      const record = deps.record();
      if (record === undefined) return;
      await record({
        event: PROJECT_WORKTREE_REMOVED_AUDIT,
        actor: actorOf(call),
        subject: auditText(id),
        outcome: 'succeeded',
        detail: { worktree: auditText(worktree) },
      }).catch(error =>
        deps.log.error('a project worktree was removed and its audit line could not be written', { error }),
      );
    });
    return jsonResponse(answer);
  };
