import path from 'node:path';
import type { ProjectInfo } from '../../../contract/index.ts';
import { isAmbientRoot } from '../../lib/discover.ts';
import type { ProjectFolders } from '../../lib/ports.ts';

/**
 * THE ONE QUESTION EVERY SOURCE OF SUGGESTIONS ASKS: may this folder be offered? It is asked of the folders ferrets ran in
 * (when a ferret starts and every time the list is read), of what is already stored (so a folder kept from before the rule
 * stops showing without any clean-up) and, by name, of what a scan found.
 *
 * Never offered: the OS temp folders and the daemon's own temp folder, a scratchpad, a `.worktrees` folder, the home or a
 * private place ({@link isAmbientRoot}), a folder Ferretry's own home fences off, a linked checkout of a repository a project
 * already holds, and a folder that is gone.
 */

/** Every git directory a registered project already holds: its own, its extra repositories' and the ones inside its folder. */
export function registeredCommons(projects: readonly ProjectInfo[]): ReadonlySet<string> {
  const commons = new Set<string>();
  for (const project of projects) {
    if (project.git !== undefined) commons.add(project.git.commonDirectory);
    for (const extra of project.extraRepos ?? []) {
      if (extra.commonDirectory !== undefined) commons.add(extra.commonDirectory);
      commons.add(path.join(extra.path, '.git'));
    }
    for (const repo of project.repos ?? []) commons.add(path.join(project.path, repo.path, '.git'));
  }
  return commons;
}

/** A repository a project holds: where it is and the git directory it shares with its linked checkouts. */
export interface HeldRepository {
  readonly path: string;
  readonly commonDirectory?: string;
}

/**
 * Every repository the projects hold, for the scan: each project's own folder, each extra repository, and each repository
 * found inside a project's folder. The scan then skips their folders, never folds one into a folder suggestion, and drops
 * their linked checkouts.
 */
export function heldRepositories(projects: readonly ProjectInfo[]): readonly HeldRepository[] {
  return projects.flatMap(project => [
    {
      path: project.path,
      ...(project.git === undefined ? {} : { commonDirectory: project.git.commonDirectory }),
    },
    ...(project.extraRepos ?? []).map(extra => ({ path: extra.path, commonDirectory: extra.commonDirectory })),
    ...(project.repos ?? []).map(repo => ({
      path: path.join(project.path, repo.path),
      commonDirectory: path.join(project.path, repo.path, '.git'),
    })),
  ]);
}

/** What the predicate needs from the machine: the folders port's own questions, nothing new. */
export type SuggestibleMachine = Pick<ProjectFolders, 'isDirectory' | 'mayName' | 'gitCommonDirectory'>;

export interface SuggestibleContext {
  readonly home: string;
  /** The OS temp folders and the daemon's own (`ProjectFolders.tempRoots`). */
  readonly tempRoots: readonly string[];
  readonly commons: ReadonlySet<string>;
}

/** The part that needs no disk: where the folder is, by its name. */
export const suggestibleByName = (folder: string, context: Pick<SuggestibleContext, 'home' | 'tempRoots'>): boolean =>
  !isAmbientRoot(folder, context.home, context.tempRoots);

/**
 * Whether `folder` may be offered; when it may, the git directory it belongs to (`undefined` for a folder that is no work
 * tree). `worktrees` asks git about the folder (one process): a scan has already left out every checkout of a registered
 * repository, so only a source that did not walk the disk pays for it.
 */
export async function suggestible(
  folder: string,
  context: SuggestibleContext,
  machine: SuggestibleMachine,
  { worktrees }: { readonly worktrees: boolean },
): Promise<{ readonly common: string | undefined } | undefined> {
  if (!suggestibleByName(folder, context)) return undefined;
  if (!(await machine.isDirectory(folder)) || !(await machine.mayName(folder))) return undefined;
  const common = worktrees ? await machine.gitCommonDirectory(folder) : undefined;
  if (common !== undefined && context.commons.has(common)) return undefined;
  return { common };
}
