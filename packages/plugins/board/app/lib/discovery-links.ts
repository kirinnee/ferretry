/**
 * A TASK THAT ENDED WHILE THE WORK GOES ON. A Discovery ends with an answer, and with next tasks when there is something to do; as long as one of
 * those is open the wish is not over, so no list and no page says a plain "Done" of it. The daemon counts them (`goesOn`): some may be tasks this
 * reader cannot see. And a Discovery may end while its design still waits for the owner: their yes counts all the same, so that is what is said first. Pure.
 */
import {
  formatTaskRef,
  IDLE,
  openNonCardBlocks,
  type TaskView,
  unreadOf,
  workLaneOf,
} from '../../contract/index.ts';

type Ended = Pick<TaskView, 'goesOn' | 'work'> & Partial<Pick<TaskView, 'worldBlocks' | 'dropped' | 'badges'>>;

/** What the daemon writes on the open block of a design that waits (`withDesignBlock`; a row holds the two together). */
const DESIGN_YES = 'design-approval';

/** Whether a task is over and something on it waits for the owner now: its design for their yes, its ferret for a look, or something for them to read (that one at any end of it). */
export const doneAndAsks = (task: Ended): boolean =>
  (task.work.stage === 'done' || (workLaneOf(task.work.stage, IDLE) === 'done' && unreadOf(task) !== undefined)) &&
  (task.dropped ?? null) === null &&
  task.badges?.includes('needs-you') === true;

/** "Goes on in &F13", "Goes on in 2 tasks", or what still waits for the owner; `null` when nothing of it is open. */
export const goesOnWords = (task: Ended): string | null => {
  if (doneAndAsks(task))
    return openNonCardBlocks(task).some(block => block.freedBy === DESIGN_YES)
      ? 'Done, its design still waits for your yes'
      : unreadOf(task) === undefined
        ? 'Done, something on it waits for you'
        : 'Ended, with something for you to read';
  const { goesOn, work } = task;
  if (goesOn === undefined || goesOn.open === 0) return null;
  const [only, ...more] = work.next ?? [];
  if (only !== undefined && more.length === 0) return `Goes on in ${formatTaskRef({ id: only })}`;
  return goesOn.open === 1 ? 'Goes on in 1 task' : `Goes on in ${String(goesOn.open)} tasks`;
};

/** The name of the lane a task stands in, or where its work goes on. */
export const laneWords = (task: Ended, laneName: string): string => goesOnWords(task) ?? laneName;
