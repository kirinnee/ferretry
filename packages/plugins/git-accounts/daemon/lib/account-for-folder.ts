/**
 * The Git account a checkout gets, read from the ONE ownership rule (`decideFolder` in the Projects contract: its decision table
 * is there). This file only reads the folder's common directory and shapes the answer; it ranks no project of its own.
 */
import { decideFolder, type ProjectInfo, type RepoBelow } from '@ferretry/plugin-projects/contract';
import type { GitAccountId } from '../../contract/index.ts';

export type CommonDirectory = (folder: string) => Promise<string | undefined>;

/** Git could not be asked about a folder (it did not answer in time, or not in a way that says anything): not the same as no repository. */
export const CHECKOUT_UNREAD: unique symbol = Symbol('checkout unread');
export type CheckoutLook = (folder: string) => Promise<string | undefined | typeof CHECKOUT_UNREAD>;
/** For a reader that decides one command, now: what could not be read is no repository there, and the next command asks again. */
export const readOnce =
  (look: CheckoutLook): CommonDirectory =>
  async folder => {
    const common = await look(folder);
    return common === CHECKOUT_UNREAD ? undefined : common;
  };

export interface FolderAccount {
  readonly account: GitAccountId;
  readonly project: string;
  readonly available: boolean;
  readonly repo?: NonNullable<ProjectInfo['repos']>[number];
  /** Set when the folder is in no repository and was judged by these (table line 8a). `repo` is then the only one with a remote, if there is only one. */
  readonly below?: readonly RepoBelow[];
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

/**
 * Table line 8a: a folder in no repository, whose project's repositories do not all have the same account. What Git gets is fixed at the start
 * and nobody guesses: a launch closes every push to a linked repository; `gh` names them, and works once it is run inside one.
 */
export interface FolderSeveral {
  readonly several: ProjectInfo;
  readonly below: readonly RepoBelow[];
}

/** Table line 8b: a folder that gets no account, above repositories that have one. A launch closes every push to a linked repository. */
export interface FolderLinkedBelow {
  readonly linkedBelow: readonly RepoBelow[];
}

/**
 * The account the ownership rule names for a folder, or `undefined` (no account: the owner's own Git setup, owner Q7). A checkout claimed by several projects is SAID (`conflict`, the claimants' names) and an unlisted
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
): Promise<FolderAccount | FolderConflict | FolderUnlisted | FolderSeveral | FolderLinkedBelow | undefined> {
  const common = await commonDirectory(folder);
  const decided = decideFolder({ projects, folder, commonDirectory: common, home });
  const { account, project } = decided;
  if (account.kind === 'conflict')
    return {
      conflict: (decided.claimants.length > 0 ? decided.claimants : [project]).flatMap(each => each?.name ?? []),
    };
  if (account.kind === 'unlisted') return { unlisted: account.project };
  if (account.kind === 'several') return { several: account.project, below: decided.below };
  if (account.kind === 'linked-below') return { linkedBelow: decided.below };
  if (account.kind === 'none' || project === undefined) return undefined;
  const named = decided.below.filter(each => each.repo.remote !== undefined);
  const above = named.length === 1 ? named[0]?.repo : undefined;
  const repo = decided.via === 'attached' ? undefined : ((decided.repo as FolderAccount['repo']) ?? above);
  return {
    account: account.account as GitAccountId,
    project: project.id,
    available: exists(account.account),
    ...(repo === undefined ? {} : { repo }),
    ...(decided.below.length === 0 ? {} : { below: decided.below }),
  };
}

/** Whether Ferretry has a say in the Git and `gh` of a ferret there: the rule gives an account, or withholds or closes something. */
export const folderWantsGithub =
  (deps: {
    readonly projects: () => Promise<readonly ProjectInfo[]>;
    readonly commonDirectory: CommonDirectory;
    readonly home: () => Promise<string>;
  }): ((folder: string) => Promise<boolean>) =>
  async folder =>
    (await decideAccountForFolder(
      folder,
      await deps.projects(),
      () => true,
      deps.commonDirectory,
      await deps.home(),
    )) !== undefined;
