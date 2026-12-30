/**
 * A TASK THAT ENDED WHILE THE WORK GOES ON. A Discovery ends with an answer, and with next tasks when there is something to do; as long as one of
 * those is open the wish is not over, so no list and no page says a plain "Done" of it. The daemon counts them (`goesOn`): some may be tasks this
 * reader cannot see. And a Discovery may end while its design still waits for the owner: their yes counts all the same, so that is what is said first. Pure.
 */
import { formatTaskRef, openNonCardBlocks, type TaskView } from '../../contract/index.ts';

type Ended = Pick<TaskView, 'goesOn' | 'work'> & Partial<Pick<TaskView, 'worldBlocks' | 'dropped' | 'badges'>>;

/** What the daemon writes on the open block of a design that waits (`withDesignBlock`; a row holds the two together). */
const DESIGN_YES = 'design-approval';

/** Whether a task is done and the owner was asked for the yes to its design and has not answered. */
export const designStillWaits = (task: Ended): boolean =>
  task.work.stage === 'done' &&
  (task.dropped ?? null) === null &&
  openNonCardBlocks(task).some(block => block.freedBy === DESIGN_YES);

/** Whether a task is done and a question on it is open for the owner: its ferret asks them to look, or asks something else. */
export const doneAndAsks = (task: Ended): boolean =>
  designStillWaits(task) ||
  (task.work.stage === 'done' && (task.dropped ?? null) === null && task.badges?.includes('needs-you') === true);

/** "Goes on in &F13", "Goes on in 2 tasks", or that its design still waits, or a question on it; `null` when nothing of it is open. */
export const goesOnWords = (task: Ended): string | null => {
  if (designStillWaits(task)) return 'Done, its design still waits for your yes';
  if (doneAndAsks(task)) return 'Done, a question on it waits for you';
  const { goesOn, work } = task;
  if (goesOn === undefined || goesOn.open === 0) return null;
  const [only, ...more] = work.next ?? [];
  if (only !== undefined && more.length === 0) return `Goes on in ${formatTaskRef({ id: only })}`;
  return goesOn.open === 1 ? 'Goes on in 1 task' : `Goes on in ${String(goesOn.open)} tasks`;
};

/** The name of the lane a task stands in, or where its work goes on. */
export const laneWords = (task: Ended, laneName: string): string => goesOnWords(task) ?? laneName;
