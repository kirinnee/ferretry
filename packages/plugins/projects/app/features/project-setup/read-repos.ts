/**
 * The Repos step's one read: a scan job in the daemon (B5-19 S4), followed about once a second, so the wait can say
 * "312 folders checked · 3 repos found" while it walks and the tab may close without stopping it.
 */
import type { ProjectReposAnswer } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { scanProjectRepos } from '../../lib/projects-api.ts';
import type { ScanProgress } from './repos-model.ts';

export const readRepos = (
  client: ProjectsClient,
  projectId: string,
  onProgress: (progress: ScanProgress) => void,
): Promise<ProjectReposAnswer> =>
  scanProjectRepos(client, projectId, {
    onProgress: job => onProgress({ foldersChecked: job.foldersChecked ?? 0, reposFound: job.reposFound ?? 0 }),
  });
