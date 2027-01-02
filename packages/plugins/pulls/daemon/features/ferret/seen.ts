import type { SeenPull } from '../../../contract/index.ts';
import type { FerretPullDeps } from './index.ts';
import { projectOfFolder } from './scope.ts';

/** What the watch already holds for one branch of the project a folder belongs to: its own snapshot, never a request to GitHub. */
export const seenOfBranch =
  (deps: Pick<FerretPullDeps, 'projects' | 'watched'>) =>
  async (folder: string, branch: string): Promise<readonly SeenPull[]> => {
    const ownership = await deps.projects.ownershipOfFolder(folder);
    const project = projectOfFolder(folder, await deps.projects.list(), ownership.commonDirectory, ownership.home);
    if (project === undefined) return [];
    const watched = (await deps.watched()).projects.find(each => each.project === project.id);
    return (watched?.repos ?? []).flatMap(repo =>
      repo.pulls
        .filter(pull => pull.headRef === branch && pull.state === 'open')
        .map(({ url, ci, draft }) => ({ url, ci, draft, seenAt: repo.checkedAt })),
    );
  };
