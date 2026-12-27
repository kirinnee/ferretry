/** The account alone, for a test that has nothing to say about the other answers. */
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  type CommonDirectory,
  decideAccountForFolder,
  type FolderAccount,
} from '../../daemon/lib/account-for-folder.ts';

export async function accountForFolder(
  folder: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
  commonDirectory: CommonDirectory,
  home?: string,
): Promise<FolderAccount | undefined> {
  const decided = await decideAccountForFolder(folder, projects, exists, commonDirectory, home);
  return decided !== undefined && 'account' in decided ? decided : undefined;
}
