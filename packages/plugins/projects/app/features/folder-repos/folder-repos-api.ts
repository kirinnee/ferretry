/**
 * THE APP'S HALF OF "A FOLDER THAT IS THERE ALREADY". The page sends only the folder; the daemon names the repositories from its own scan and asks
 * Git accounts itself. "Make it a project" is TWO calls, both made by the create flow: the registration (the page's own, so its notice and list stay
 * right), then the account link. A failed link keeps the project and offers only the link again.
 */
import { type FolderReposAnswer, FolderReposAnswerSchema, FolderReposRequestSchema } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';

const FOLDER_REPOS_ROUTE = 'POST /v1/projects/folder-repos';

/** `pressed`: the person pressed Unlock, so this read may ask for the passkey step-up; every other read is the page's own. */
export const readFolderRepos = async (
  client: ProjectsClient,
  path: string,
  pressed = false,
): Promise<FolderReposAnswer> => {
  const body = FolderReposRequestSchema.parse({ path });
  return FolderReposAnswerSchema.parse(
    await (pressed
      ? client.call(FOLDER_REPOS_ROUTE, { body, quiet: false })
      : client.call(FOLDER_REPOS_ROUTE, { body })),
  );
};
