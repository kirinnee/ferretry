/** The app's half of the repo merge order: one route, and the contract parses the request. */
import { z } from 'zod';
import { RepoAddressSchema, SetRepoOrderRequestSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';

const SET_ORDER_ROUTE = 'PUT /v1/projects/:id/repo-order';
const AnswerSchema = z.strictObject({ order: z.array(RepoAddressSchema) });

/** Saves the merge order (first merges first); an empty list goes back to the order the repos were found in. Answers the order now in force. */
export const saveRepoOrder = async (
  client: ProjectsClient,
  projectId: string,
  order: readonly string[],
): Promise<readonly string[]> =>
  AnswerSchema.parse(
    await client.call(SET_ORDER_ROUTE, { params: { id: projectId }, body: SetRepoOrderRequestSchema.parse({ order }) }),
  ).order;
