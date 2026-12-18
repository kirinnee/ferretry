import type { BoardProjectId } from '../../../contract/index.ts';
import { BoardError } from './errors.ts';

/**
 * The name of the project when its board is ARCHIVED (Projects, "Archived"), else `undefined`. An archived board is read-only: a new
 * task on it and any change to one of its tasks is refused with a sentence; every read still works. Absent, no board is read-only.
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
