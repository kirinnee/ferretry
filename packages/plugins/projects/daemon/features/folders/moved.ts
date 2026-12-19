import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectId } from '../../../contract/index.ts';
import type { FilesRefresh } from '../files/refresh.ts';
import { SUGGESTIONS_SCAN_JOB } from '../suggestions/index.ts';

/** How a move was confirmed: a folder the person said holds a DIFFERENT repository is not the old checkouts moved. */
export interface MovedHow {
  readonly confirmedDifferent: boolean;
}

/**
 * What the move route was told about each move it is running, read by what follows the move. The route writes it BEFORE the
 * registry moves the folder and takes it back after, so a move that wrote nothing leaves nothing behind.
 */
export class MoveConfirmations {
  readonly #asked = new Map<ProjectId, MovedHow>();
  note(id: ProjectId, how: MovedHow): void {
    this.#asked.set(id, how);
  }
  take(id: ProjectId): MovedHow {
    const how = this.#asked.get(id) ?? { confirmedDifferent: false };
    this.#asked.delete(id);
    return how;
  }
}

export interface MovedFolderDeps {
  /** What the move route recorded about how each move was confirmed. */
  readonly confirmations: MoveConfirmations;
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
export function afterMove(deps: MovedFolderDeps): (id: ProjectId, from: string, to: string) => Promise<void> {
  return async (id, from, to) => {
    const how = deps.confirmations.take(id);
    deps.refresh().registered(id);
    deps.kernel.jobs.kick(SUGGESTIONS_SCAN_JOB);
    if (how.confirmedDifferent && (await deps.isFolder(from).catch(() => true))) return;
    await deps
      .ferrets()
      ?.relocateWorktrees?.(from, to)
      .catch(error => deps.kernel.log.error('a moved project’s worktree records could not follow it', { error }));
  };
}
