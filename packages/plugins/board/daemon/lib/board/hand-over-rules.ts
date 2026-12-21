/**
 * WHEN A TASK MAY BE HANDED TO A SESSION: the rules the one write that assigns it judges (`BoardService.assignTo`). Pure and total:
 * each throws the refusal, or returns.
 */
import { formatTaskRef, type Task } from '../../../contract/index.ts';
import { effectiveAssignee } from './authority.ts';
import { BoardError } from './errors.ts';
import { taskCategory } from './graph.ts';
import type { TaskHolders } from './service.ts';

/**
 * The task must still be held as the start judged it (the caller's authority survives a change of assignee, so authority alone
 * cannot tell a second start from the first), and be open work: a dropped or finished task is not handed on.
 */
export const requireHandable = (task: Task, held: TaskHolders, doing: string): void => {
  if (task.owner !== held.owner || task.assignee !== held.assignee) {
    throw new BoardError(
      'version-conflict',
      `${formatTaskRef(task)} changed hands since you chose it (now held by ${effectiveAssignee(task)}); nothing was assigned`,
    );
  }
  const ended = task.dropped !== null ? 'dropped' : taskCategory(task) === 'closed' ? 'done' : null;
  if (ended !== null)
    throw new BoardError(
      'invalid',
      `${formatTaskRef(task)} is ${ended}: a finished task is not handed on (a new task is a new task); you cannot ${doing}`,
    );
};
