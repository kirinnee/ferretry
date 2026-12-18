import { ApiError, jsonResponse, type ConfigWriteOutcome, type RouteHandler } from '@ferretry/kernel/contract';
import { type ProjectId, repoMergeOrder, SetRepoOrderRequestSchema } from '../../../contract/index.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { projectId } from './routes.ts';

/** What the route needs of the settings file: write one project's `repos` section (`undefined` removes it). */
export type WriteRepoSection = (
  id: ProjectId,
  repos: { readonly order: readonly string[] } | undefined,
) => Promise<ConfigWriteOutcome>;

const refusal = (outcome: ConfigWriteOutcome): ApiError | undefined => {
  if (outcome.kind === 'written') return undefined;
  if (outcome.kind === 'conflict')
    return new ApiError(409, 'the project settings changed while you were editing; read them again', 'conflict');
  if (outcome.kind === 'held')
    return new ApiError(409, 'the project settings write waits for the owner', 'held_for_owner');
  return new ApiError(422, 'the project settings file refused the order', 'settings_refused');
};

/**
 * `PUT /v1/projects/:id/repo-order` `{ order }`: saves the order a card's pull requests merge in (first merges first) in the
 * project's settings file, and answers the order now in force (saved first, then the repositories found and not named). An
 * empty list removes the saved order, so the found order stands again. Only the `repos` key is edited, so every comment in
 * the file stays. A person's act; it widens nothing.
 */
export const repoOrderRoute =
  (registry: ProjectRegistry, write: WriteRepoSection): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const body = await parseBody(call.request, SetRepoOrderRequestSchema);
    const project = await registry.find(id);
    if (project === undefined) throw new ApiError(404, `no project ${id}`, 'not-found');
    const order = [...new Set(body.order.map(address => address.toLowerCase()))];
    const failed = refusal(await write(id, order.length === 0 ? undefined : { order }));
    if (failed !== undefined) throw failed;
    return jsonResponse({ order: repoMergeOrder(project.repos, order) });
  };
