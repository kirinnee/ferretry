/**
 * A TASK THAT ENDED WHILE THE WORK GOES ON. A Discovery ends with an answer, and with next tasks when there is something to do; as long as one of
 * those is open the wish is not over, so no list and no page says a plain "Done" of it. The daemon counts them (`goesOn`): some may be tasks this
 * reader cannot see. Pure.
 */
import { formatTaskRef, type TaskView } from '../../contract/index.ts';

type Ended = Pick<TaskView, 'goesOn' | 'work'>;

/** "Goes on in &F13", "Goes on in 2 tasks"; `null` when nothing that came from it is open. */
export const goesOnWords = ({ goesOn, work }: Ended): string | null => {
  if (goesOn === undefined || goesOn.open === 0) return null;
  const [only, ...more] = work.next ?? [];
  if (only !== undefined && more.length === 0) return `Goes on in ${formatTaskRef({ id: only })}`;
  return goesOn.open === 1 ? 'Goes on in 1 task' : `Goes on in ${String(goesOn.open)} tasks`;
};

/** The name of the lane a task stands in, or where its work goes on. */
export const laneWords = (task: Ended, laneName: string): string => goesOnWords(task) ?? laneName;
