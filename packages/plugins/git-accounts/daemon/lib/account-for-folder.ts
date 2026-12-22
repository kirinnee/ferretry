/**
 * The Git account a checkout gets, read from the ONE ownership rule (`decideFolder` in the Projects contract: its decision table
 * is there). This file only reads the folder's common directory and shapes the answer; it ranks no project of its own.
 */
import { decideFolder, type ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccountId } from '../../contract/index.ts';

export type CommonDirectory = (folder: string) => Promise<string | undefined>;

export interface FolderAccount {
  readonly account: GitAccountId;
  readonly project: string;
  readonly available: boolean;
  readonly repo?: NonNullable<ProjectInfo['repos']>[number];
}

/**
 * A checkout that two or more configured projects (or two accounts of one project) claim and the ownership rule cannot choose
 * between (table lines 1x, 6t, 6c). `conflict` names each claimant. A launch REFUSES on it; every other reader treats it as "no account".
 */
export interface FolderConflict {
  readonly conflict: readonly string[];
}

/**
 * Table line 7: a checkout no project names, inside a project whose scan was cut at its cap, so it is most likely one of that
 * project's unlisted clones. A launch gives it no identity at all; every other reader treats it as "no account".
 */
export interface FolderUnlisted {
  readonly unlisted: ProjectInfo;
}

/** The account the ownership rule names for a folder, or `undefined` (no account: the owner's own Git setup, owner Q7). */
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

/**
 * {@link accountForFolder}, but a checkout claimed by several projects is SAID (`conflict`, the claimants' names) and an unlisted
 * clone of a capped scan is SAID (`unlisted`) instead of being answered like a folder that takes the owner's own Git setup.
 * ONE disk read, however many checkouts the projects hold: Git is asked for the FOLDER's common directory, and every project
 * answers from the directories its rows recorded. A checkout that moved since the project's last scan is learned by the next scan.
 */
export async function decideAccountForFolder(
  folder: string,
  projects: readonly ProjectInfo[],
  exists: (account: string) => boolean,
  commonDirectory: CommonDirectory,
  home?: string,
): Promise<FolderAccount | FolderConflict | FolderUnlisted | undefined> {
  const common = await commonDirectory(folder);
  if (common === undefined) return undefined;
  const decided = decideFolder({ projects, folder, commonDirectory: common, home });
  const { account, project } = decided;
  if (account.kind === 'conflict')
    return {
      conflict: (decided.claimants.length > 0 ? decided.claimants : [project]).flatMap(each => each?.name ?? []),
    };
  if (account.kind === 'unlisted') return { unlisted: account.project };
  if (account.kind === 'none' || project === undefined) return undefined;
  const repo = decided.via === 'attached' ? undefined : (decided.repo as FolderAccount['repo']);
  return {
    account: account.account as GitAccountId,
    project: project.id,
    available: exists(account.account),
    ...(repo === undefined ? {} : { repo }),
  };
}
