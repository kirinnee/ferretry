/**
 * WHO MAY JOIN TASKS, AND TAKE A JOIN BACK: the owner any of them; a lead those that are its own or a ferret's below it, on one project. What the
 * owner dropped or closed no ferret touches. The task of a lead that ENDED for good may be tidied by any lead of the same project, but a ferret
 * above the ended one that lives is asked first; an end is read from the record, and one that cannot be read is no end. All work outside a repository
 * lies on the one board "Unfiled", so that board says nothing about whose folder it was: there only the owner, or a lead above, tidies it.
 */
import {
  type BoardProjectId,
  formatTaskRef,
  type Task,
  UNFILED_PROJECT_ID,
  unreadOf,
} from '../../../../contract/index.ts';
import { type BoardCaller, type BoardStanding, effectiveAssignee, mayDo } from '../authority.ts';
import { BoardError } from '../errors.ts';
import { taskCategory } from '../graph.ts';
import { unreadRefusal } from '../task-actions.ts';
import { type HelperDirectory, helperRefusal } from '../helper-limits.ts';
import { ancestorsOf } from '../lineage.ts';
import type { FerretParents } from '../ports.ts';

export interface MergeAuthorityPorts {
  readonly parents: FerretParents;
  readonly helpers: HelperDirectory;
  readonly standing: (caller: BoardCaller, task: Task) => Promise<BoardStanding>;
  readonly projectOf: (ferret: string) => Promise<BoardProjectId>;
  /** Whether the ferret ended for good, by its record. `false` when nobody can tell. */
  readonly ended: (ferret: string) => Promise<boolean>;
}

/** Whether the word that ended the task was the owner's. */
const endedByOwner = (task: Task): boolean => {
  if (task.dropped !== null) return task.history.findLast(event => event.type === 'dropped')?.actor.kind === 'owner';
  if (taskCategory(task) !== 'closed') return false;
  return task.history.findLast(event => event.type === 'staged')?.actor.kind === 'owner';
};

/** A helper asks its lead. */
export const requireLead = async (ports: MergeAuthorityPorts, caller: BoardCaller): Promise<void> => {
  const refusal = caller.kind === 'ferret' ? await helperRefusal(ports.helpers, caller.ferret, 'join tasks') : null;
  if (refusal !== null) throw new BoardError('forbidden', refusal);
};

export const requireMayJoin = async (ports: MergeAuthorityPorts, caller: BoardCaller, task: Task): Promise<void> => {
  if (caller.kind !== 'ferret') return;
  const ref = formatTaskRef(task);
  if (endedByOwner(task))
    throw new BoardError(
      'forbidden',
      `the owner ${task.dropped === null ? 'closed' : 'dropped'} ${ref}, so only the owner touches it`,
    );
  if (mayDo('drop', await ports.standing(caller, task))) return;
  const assignee = effectiveAssignee(task);
  const chain = [
    task.owner,
    ...(await ancestorsOf(task.owner, ports.parents)),
    assignee,
    ...(await ancestorsOf(assignee, ports.parents)),
  ];
  for (const ferret of new Set(chain))
    if (!(await ports.ended(ferret))) {
      const address = await ports.helpers.addressOf(ferret).catch(() => ferret);
      throw new BoardError(
        'forbidden',
        `${ref} is not yours: it is ${address}'s to say. Write to it (fy send ${address} "…"), or ask the lead above you`,
      );
    }
  if (task.projectId === UNFILED_PROJECT_ID)
    throw new BoardError(
      'forbidden',
      `${ref} is on no project, so nobody can tell that it belongs to the work of yours: ask the owner`,
    );
  if ((await ports.projectOf(caller.ferret)) !== task.projectId)
    throw new BoardError('forbidden', `${ref} is on another project than the one you work on: ask the owner`);
};

/** What waits to be read on a task ends with the task, so no ferret joins it away before the owner has it. */
export const requireRead = (caller: BoardCaller, task: Task): void => {
  if (caller.kind === 'ferret' && unreadOf(task) !== undefined) throw new BoardError('forbidden', unreadRefusal(task));
};

/** One project, unless the owner says so. */
export const requireOneProject = (caller: BoardCaller, tasks: readonly Task[]): void => {
  if (caller.kind !== 'ferret') return;
  const [first] = tasks;
  const other = tasks.find(task => task.projectId !== first?.projectId);
  if (first !== undefined && other !== undefined)
    throw new BoardError(
      'forbidden',
      `${formatTaskRef(first)} and ${formatTaskRef(other)} are on two projects: only the owner joins them`,
    );
};
