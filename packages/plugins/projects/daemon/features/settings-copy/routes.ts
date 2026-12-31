import type { AuditDraft } from '@ferretry/core-gate/contract';
import {
  ApiError,
  decodeParameter,
  jsonResponse,
  type Log,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  PROJECT_SETTINGS_PROPOSAL_CLEARED_AUDIT,
  PROJECT_SETTINGS_PROPOSED_AUDIT,
  ProjectIdSchema,
  SettingsCopyRequestSchema,
  SettingsProposalSchema,
} from '../../../contract/index.ts';
import { actorOf, auditText, byFerret } from '../../lib/audit.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import type { SettingsProposals } from './service.ts';

export interface SettingsCopyDeps {
  /** Gate's audit door, or nothing when Gate is not there. */
  readonly record: () => ((draft: AuditDraft) => Promise<void>) | undefined;
  readonly log: Pick<Log, 'error'>;
}

const idOf = (raw: string | undefined) => {
  const id = ProjectIdSchema.safeParse(decodeParameter(raw ?? ''));
  if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
  return id.data;
};

/** One audit line about one project, by id only. A line that cannot be written never undoes what was done. */
async function audit(
  call: Parameters<RouteHandler>[0],
  deps: SettingsCopyDeps,
  event: typeof PROJECT_SETTINGS_PROPOSED_AUDIT,
  id: string,
): Promise<void> {
  const record = deps.record();
  if (record === undefined) return;
  const detail = byFerret(call);
  await record({
    event,
    actor: actorOf(call),
    subject: auditText(id),
    outcome: 'succeeded',
    ...(detail === undefined ? {} : { detail }),
  }).catch(error =>
    deps.log.error('project settings changed hands and the audit line could not be written', { error }),
  );
}

/** `GET /v1/projects/:id/settings-proposal`: what another machine proposed for this project, or `{ proposal: null }`. */
export const proposalReadRoute =
  (registry: ProjectRegistry, proposals: SettingsProposals): RouteHandler =>
  async call => {
    const id = idOf(call.params.get('id'));
    if ((await registry.find(id)) === undefined) throw new ApiError(404, `no project ${id}`, 'not-found');
    return jsonResponse({ proposal: (await proposals.get(id)) ?? null });
  };

/**
 * `PUT /v1/projects/:id/settings-proposal` `{ from, files }`: another machine proposes its settings for this project. They
 * are held and nothing is applied. A newer proposal replaces the older. A person's act, one audit line by id.
 */
export const proposalPutRoute =
  (registry: ProjectRegistry, proposals: SettingsProposals, deps: SettingsCopyDeps): RouteHandler =>
  async call => {
    const id = idOf(call.params.get('id'));
    const found = await registry.find(id);
    if (found === undefined) throw new ApiError(404, `no project ${id}`, 'not-found');
    if (found.archivedAt !== undefined)
      throw new ApiError(422, 'this project is archived here; unarchive it to receive settings', 'project_archived');
    const request = await parseBody(call.request, SettingsCopyRequestSchema);
    const held = await proposals.hold(id, request);
    if (!held.ok) throw new ApiError(held.error.status, held.error.message, held.error.code);
    await audit(call, deps, PROJECT_SETTINGS_PROPOSED_AUDIT, id);
    return jsonResponse({ proposal: held.proposal });
  };

/**
 * `DELETE /v1/projects/:id/settings-proposal?revision=`: the owner applied or discarded the proposal with that revision (the one
 * they reviewed). It is dropped only if it is still the one held: a newer proposal that arrived while
 * they were reading stays, and the answer is that proposal. A repeat answers the same.
 */
export const proposalClearRoute =
  (registry: ProjectRegistry, proposals: SettingsProposals, deps: SettingsCopyDeps): RouteHandler =>
  async call => {
    const id = idOf(call.params.get('id'));
    if ((await registry.find(id)) === undefined) throw new ApiError(404, `no project ${id}`, 'not-found');
    const reviewed = SettingsProposalSchema.shape.revision.safeParse(queryValue(call.request, 'revision'));
    if (!reviewed.success)
      throw new ApiError(400, 'name the proposal you reviewed with ?revision=', 'invalid_reviewed_proposal');
    if (await proposals.clear(id, reviewed.data)) await audit(call, deps, PROJECT_SETTINGS_PROPOSAL_CLEARED_AUDIT, id);
    return jsonResponse({ proposal: (await proposals.get(id)) ?? null });
  };
