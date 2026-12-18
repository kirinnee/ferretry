import type { BoardProjectId } from '../../../contract/index.ts';
import { BoardError } from './errors.ts';

/**
 * The name of the project when its board is ARCHIVED (Projects, "Archived"), else `undefined`. An archived board is read-only: every
 * write a person or a ferret makes (a new task, an action, a done, a start trigger, a skip, a spawn, a hand-over, the owner's start)
 * is refused with a sentence; every read still works. The one write it still takes is the GitHub PR watcher's (`recordPullRequests`):
 * a merged PR is a fact about GitHub, so the card records it and moves forward. Absent, no board is read-only.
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
