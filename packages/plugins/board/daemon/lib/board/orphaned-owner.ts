/**
 * THE ADOPTION RULE: the ended owner ferret a live lead may adopt a task from, or the refusal (split from the board service).
 */
import { categoryOf, formatTaskRef, type BoardProjectId, type LaneSet, type Task } from '../../../contract/index.ts';
import { presenceOf, type FerretRoster } from './activity.ts';
import { type BoardCaller, effectiveAssignee } from './authority.ts';
import { BoardError } from './errors.ts';

/**
 * The standing of the sessions an adoption rests on, held still while its task is written: `fresh` is their roster read
 * after the hold was taken, and `held` names them (the task's owner ferret, its assignee and the adopter).
 */
export interface AdoptionHold {
  readonly fresh: FerretRoster;
  readonly held: readonly string[];
}

/**
 * The ended owner ferret a live lead may ADOPT this task from, or the refusal: the caller is a lead (the roster read under
 * the hold says it was started by nobody: a caller it cannot place is refused, never presumed a lead), alive, working on
 * the task's own board; the task is open work; and its owner ferret AND its assignee are both ended, as that same
 * roster says (a session the roster cannot read is never taken for ended). The hold names the holders of the task as it
 * was read before the write; a task that has other holders now is refused. Nothing else about authority changes: the
 * adopter is then the task's owner ferret and assignee, and judged as one.
 */
export const orphanedOwnerOf = async (
  caller: BoardCaller,
  task: Task,
  hold: AdoptionHold | undefined,
  laneSet: () => Promise<LaneSet>,
  projectOf: (ferret: string) => Promise<BoardProjectId>,
): Promise<string> => {
  const ref = formatTaskRef(task);
  if (caller.kind !== 'ferret')
    throw new BoardError(
      'forbidden',
      `adopt is a ferret's: the owner assigns ${ref} with \`fy task assign ${ref} <ferret>\``,
    );
  if (task.dropped !== null) throw new BoardError('invalid', `${ref} is dropped: nothing to adopt`);
  const category = categoryOf(await laneSet(), task.laneId);
  if (category.ok && category.value === 'closed') throw new BoardError('invalid', `${ref} is closed: nothing to adopt`);
  if (hold === undefined)
    throw new BoardError(
      'forbidden',
      `which ferrets are alive cannot be read here, so ${ref} cannot be shown to be orphaned`,
    );
  const roster = hold.fresh;
  const holders = [...new Set([task.owner, effectiveAssignee(task)])];
  if (holders.some(holder => !hold.held.includes(holder))) {
    throw new BoardError('version-conflict', `${ref} changed hands while it was being adopted: try again`);
  }
  const alive = holders.filter(holder => presenceOf(roster, holder) !== 'dead');
  if (alive.length > 0) {
    throw new BoardError(
      'forbidden',
      `${ref} is not orphaned: ${alive.join(', ')} ${alive.length === 1 ? 'has' : 'have'} not ended`,
    );
  }
  if (presenceOf(roster, caller.ferret) !== 'alive')
    throw new BoardError('forbidden', `only a live ferret may adopt ${ref}`);
  const session = roster.sessions.get(caller.ferret);
  if (session?.lead !== undefined)
    throw new BoardError('forbidden', `only a lead may adopt ${ref}: ${caller.ferret} was started by ${session.lead}`);
  if (session?.configRead !== true)
    throw new BoardError(
      'forbidden',
      `only a lead may adopt ${ref}: who started ${caller.ferret} cannot be read, so it is not shown to be a lead`,
    );
  if ((await projectOf(caller.ferret)) !== task.projectId) {
    throw new BoardError(
      'forbidden',
      `${ref} is on another board than the one you work on: only a lead on its board may adopt it`,
    );
  }
  return task.owner;
};
