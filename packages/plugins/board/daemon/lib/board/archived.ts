import type { BoardProjectId } from '../../../contract/index.ts';
import { BoardError } from './errors.ts';

/**
 * The name of the project when its board is ARCHIVED (Projects, "Archived"), else `undefined`. An archived board is read-only: a new
 * task on it and any change to one of its tasks is refused with a sentence; every read still works. Absent, no board is read-only.
 */
export type ArchivedBoards = (projectId: BoardProjectId) => Promise<string | undefined>;

/** Refuses a write to an archived board, saying which project and the way back. */
export const refuseArchived = async (
  archived: ArchivedBoards | undefined,
  projectId: BoardProjectId,
): Promise<void> => {
  const name = await archived?.(projectId);
  if (name !== undefined)
    throw new BoardError(
      'forbidden',
      `${name} is archived, so its board is read-only. Unarchive the project to change it.`,
    );
};
