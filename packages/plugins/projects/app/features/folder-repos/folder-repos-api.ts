/**
 * THE APP'S HALF OF "A FOLDER THAT IS THERE ALREADY". The page sends only the folder; the daemon names the repositories from its own scan and
 * asks Git accounts itself. "Make it a project" is TWO calls: the project is made first (`registerProject`), then the account is linked
 * (`setProjectAccounts`). The second may fail and the first stands: the answer says which, so the page never makes a second project.
 */
import {
  type FolderReposAnswer,
  FolderReposAnswerSchema,
  FolderReposRequestSchema,
  type ProjectInfo,
} from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { reasonOf } from '../../lib/client.ts';
import { registerProject } from '../../lib/projects-api.ts';
import { setProjectAccounts } from '../create-project/accounts-api.ts';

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

export type MakeResult =
  | { readonly kind: 'made'; readonly project: ProjectInfo }
  | { readonly kind: 'made-unlinked'; readonly project: ProjectInfo; readonly problem: string }
  | { readonly kind: 'refused'; readonly problem: string };

/** First call: the project. Second call (only when an account is chosen): the link. A failed link leaves the project made. */
export const makeProject = async (
  client: ProjectsClient,
  input: { readonly folder: string; readonly account: string | undefined },
): Promise<MakeResult> => {
  let project: ProjectInfo;
  try {
    project = await registerProject(client, { kind: 'existing-folder', path: input.folder });
  } catch (cause) {
    return { kind: 'refused', problem: reasonOf(cause) };
  }
  if (input.account === undefined) return { kind: 'made', project };
  return await linkAccount(client, project, input.account);
};

/** The second call alone: offered again after a failed link, never a second project. */
export const linkAccount = async (
  client: ProjectsClient,
  project: ProjectInfo,
  account: string,
): Promise<MakeResult> => {
  try {
    return { kind: 'made', project: await setProjectAccounts(client, project.id, [account]) };
  } catch (cause) {
    return { kind: 'made-unlinked', project, problem: reasonOf(cause) };
  }
};
