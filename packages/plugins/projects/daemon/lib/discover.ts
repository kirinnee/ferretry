import { basename, dirname } from 'node:path';
import type { FerretStartedPayload } from '@ferretry/core-ferrets/contract';
import { isAtOrUnder, isHomeOrAbove, isPrivateBelowHome } from '../features/folders/fence.ts';
import type { ProjectFolders } from './ports.ts';
import type { ProjectRegistry } from './registry.ts';

/**
 * Where the OS keeps scratch space: a repository there is a test's or a tool's, not the owner's. Judged on the real path,
 * and never for a place inside the owner's own home (a home that itself sits in a temp folder is still the owner's).
 */
const TEMP_TREES: readonly string[] = ['/tmp', '/var/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];

/** A folder name the harness keeps its linked worktrees under: those resolve to their main checkout, never to themselves. */
const WORKTREE_FOLDER = '.worktrees';
/** A folder name agents keep their throwaway files in: nothing under one is the owner's project. */
const SCRATCHPAD_FOLDER = 'scratchpad';

/**
 * Whether a folder is somewhere a project is never guessed at: the owner's home itself or any folder above it
 * (a tracked home is dotfiles, not a project; a tracked `/` is a machine), the OS temp folders and the daemon's own temp
 * folder (`tempRoots`, from the folders port), a scratchpad, a worktrees folder, and
 * a private place inside the home (`~/.claude`, `~/.ssh`, …). Ferretry's own home is the `imports` fence's (`mayName`).
 * This is the by-name half of the ONE suggestion predicate (`features/suggestions/suggestible.ts`).
 */
export function isAmbientRoot(root: string, home: string, tempRoots: readonly string[] = []): boolean {
  if (isAtOrUnder(home, root)) return true;
  const inHome = isAtOrUnder(root, home);
  if (!inHome && TEMP_TREES.some(tree => isAtOrUnder(root, tree))) return true;
  // The daemon's own temp folder counts wherever it is, unless it is the home itself or above it (never the owner's whole home).
  if (tempRoots.some(tree => !isAtOrUnder(home, tree) && isAtOrUnder(root, tree))) return true;
  const segments = root.split('/');
  if (segments.includes(WORKTREE_FOLDER) || segments.some(name => name.toLowerCase() === SCRATCHPAD_FOLDER))
    return true;
  return inHome && isPrivateBelowHome(root.slice(home.length).split('/').filter(Boolean));
}

/**
 * A ferret started somewhere: when that is inside a git repository nobody registered, the repository is REMEMBERED as a
 * folder ferrets ran in, so it is suggested (`daemon/features/suggestions`) and a person can make it a project in one tap.
 * Nothing is ever registered here: a project is made only by a person's confirmation. The repository is the main checkout,
 * named by git's common directory, so a ferret in a subfolder or a linked worktree marks the repository, not the place it stands.
 *
 * A repository that sits inside a registered project's folder is not marked: the ferret is working in that project. A
 * repository that is known (by its folder or by its git directory) is not marked either. A repository whose common directory
 * is not the `.git` of a main checkout (bare, a submodule's) is not guessed at, and neither is one whose named root git does
 * not itself call a checkout of that repository (a bare repository that happens to be named `.git`). Ambient places
 * ({@link isAmbientRoot}) and Ferretry's own home are never marked.
 */
export async function noteStartedFolder(
  started: Pick<FerretStartedPayload, 'folder'>,
  folders: ProjectFolders,
  registry: ProjectRegistry,
  seen: { markSeen(root: string): Promise<void> },
): Promise<void> {
  const common = await folders.gitCommonDirectory(started.folder);
  if (common === undefined || basename(common) !== '.git') return;
  const root = dirname(common);
  const home = await folders.home();
  if (isAmbientRoot(root, home, await folders.tempRoots())) return;
  if (!(await folders.mayName(root))) return;
  if (!(await folders.isCheckout(root, common))) return;
  const known = await registry.list();
  // A project at the home folder or above holds nothing (see the registry), so it does not hide the repositories under it.
  if (
    known.some(
      project =>
        (isAtOrUnder(root, project.path) && !isHomeOrAbove(project.path, home)) ||
        (project.extraRepos ?? []).some(extra => isAtOrUnder(root, extra.path) || extra.commonDirectory === common) ||
        project.git?.commonDirectory === common,
    )
  )
    return;
  await seen.markSeen(root);
}
