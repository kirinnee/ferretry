/**
 * The Repos step's one read: what is inside the project's folder. Today the plain route answers once at the end (so the wait
 * shows no counts); the scan job (B5-19 S4) reports `foldersChecked` and `reposFound` through `onProgress` as it walks.
 */
import { type ProjectReposAnswer, ProjectReposAnswerSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import type { ScanProgress } from './repos-model.ts';

const REPOS_ROUTE = 'GET /v1/projects/:id/repos';

export const readRepos = async (
  client: ProjectsClient,
  projectId: string,
  _onProgress: (progress: ScanProgress) => void,
): Promise<ProjectReposAnswer> =>
  ProjectReposAnswerSchema.parse(await client.call(REPOS_ROUTE, { params: { id: projectId } }));
