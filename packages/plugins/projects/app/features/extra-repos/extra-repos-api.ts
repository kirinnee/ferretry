/** The app's half of "repos from elsewhere": the contract parses the request and the answer. */
import { ExtraRepoRequestSchema, type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';

const ADD_EXTRA_ROUTE = 'POST /v1/projects/:id/repos/extra';
const REMOVE_EXTRA_ROUTE = 'DELETE /v1/projects/:id/repos/extra';

/** Adds the git repository at `path` (outside the project's folder) to the project; answers the project. */
export const addExtraRepo = async (client: ProjectsClient, projectId: string, path: string): Promise<ProjectInfo> =>
  ProjectInfoSchema.parse(
    await client.call(ADD_EXTRA_ROUTE, { params: { id: projectId }, body: ExtraRepoRequestSchema.parse({ path }) }),
  );

/** Takes the repository at `path` off the project (the folder is left alone); answers the project. */
export const removeExtraRepo = async (client: ProjectsClient, projectId: string, path: string): Promise<ProjectInfo> =>
  ProjectInfoSchema.parse(
    await client.call(REMOVE_EXTRA_ROUTE, { params: { id: projectId }, body: ExtraRepoRequestSchema.parse({ path }) }),
  );
