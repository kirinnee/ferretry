import type { BoardProjectId } from '../../../contract/index.ts';
import { BoardError } from './errors.ts';

/**
 * The name of the project when its board is ARCHIVED (Projects, "Archived"), else `undefined`. An archived board is read-only: every
 * task, lane or switch write is refused with a sentence, and automatic refiles, closes, returns and settlement leave it alone
 * until unarchive; every read still works. Two daemon writes still land: the clash settler (it keeps the machine's queue whole, but
 * leaves an archived card itself alone) and the GitHub PR watcher's (`recordPullRequests`) for a card without Work: a merged PR
 * is a fact about GitHub, so the card records it and moves forward. A Work task's stage change waits (the typed skip below).
 * Absent, no board is read-only.
 */
export type ArchivedBoards = (projectId: BoardProjectId) => Promise<string | undefined>;

/** Distinguishes a read-only board from other refusals, so background writers can skip it quietly. */
class ArchivedBoardError extends BoardError {}

/** A background write skips archived boards without recording its cause as handled; a later poll may try again. */
export const skipArchived = async <T>(write: () => Promise<T>, skipped: T): Promise<T> => {
  try {
    return await write();
  } catch (error) {
    if (error instanceof ArchivedBoardError) return skipped;
    throw error;
  }
};

/** The shared write check; sweeps use the boolean to leave a card for after unarchive. */
export const isArchivedBoard = async (
  archived: ArchivedBoards | undefined,
  projectId: BoardProjectId,
): Promise<boolean> => (await archived?.(projectId)) !== undefined;

/** Refuses a write to an archived board, saying which project and the way back. */
export const refuseArchived = async (
  archived: ArchivedBoards | undefined,
  projectId: BoardProjectId,
): Promise<void> => {
  const name = await archived?.(projectId);
  if (name !== undefined)
    throw new ArchivedBoardError(
      'forbidden',
      `${name} is archived, so its board is read-only. Unarchive the project to change it.`,
    );
};
