import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectId } from '../../../contract/index.ts';
import type { MovedHow } from '../../lib/registry.ts';
import type { FilesRefresh } from '../files/refresh.ts';
import { SUGGESTIONS_SCAN_JOB } from '../suggestions/index.ts';

export interface MovedFolderDeps {
  /** The file finder's held index: it points at the old folder. Read at use, as it is built after the registry. */
  readonly refresh: () => Pick<FilesRefresh, 'registered'>;
  readonly kernel: Pick<KernelPorts, 'jobs' | 'log'>;
  /** Ferrets, once bound; `undefined` while it is off or not yet there. */
  readonly ferrets: () => Pick<FerretsApi, 'relocateWorktrees'> | undefined;
  /** Whether a folder is still there as a folder. */
  readonly isFolder: (folder: string) => Promise<boolean>;
}

/**
 * What follows a project's folder when it moves. The held file index is dropped and the suggestion scan runs again (the folder
 * it names is registered, or not, now). Ferretry's own worktree records name the old folder too, so they are carried to the
 * new one, or every managed checkout of the project lists as untracked (Tidy never offers it, a move says "adopt it first", a
 * delete is refused). A failure there never undoes the move the person asked for: it is logged, and the records stay as they
 * were.
 *
 * A move the person confirmed as a DIFFERENT repository is not the checkouts carried over: while the old folder is still
 * there its checkouts are still the project's records, so they are left naming it (rewriting them would point records at
 * checkouts that are not at the new folder).
 */
export function afterMove(
  deps: MovedFolderDeps,
): (id: ProjectId, from: string, to: string, how: MovedHow) => Promise<void> {
  return async (id, from, to, how) => {
    deps.refresh().registered(id);
    deps.kernel.jobs.kick(SUGGESTIONS_SCAN_JOB);
    if (how.confirmedDifferent && (await deps.isFolder(from).catch(() => true))) return;
    await deps
      .ferrets()
      ?.relocateWorktrees?.(from, to)
      .catch(error => deps.kernel.log.error('a moved project’s worktree records could not follow it', { error }));
  };
}
