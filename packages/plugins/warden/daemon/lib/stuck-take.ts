import { takesOf, standingTake, type Take, type TaskView } from '@ferretry/plugin-board/contract';
import { latestEventMs } from './stuck-unmoved.ts';
import { instantMs } from './time.ts';

/** What every message to a lead ends with: silence is an answer too. */
export const NO_ANSWER = 'With no answer in 10 minutes of your own time, the next lead above you hears it.';

/**
 * Whoever said that it has the task, later than `since` and than anything that happened on it. Asked of a task the board calls stuck, so
 * that word is over: the next to hear is the lead above THAT ferret. After a lead was told only its own word counts (`by`): said again by
 * a ferret below it, the same lead would hear the same again.
 */
export const takeSince = (
  view: Pick<TaskView, 'history'>,
  since: string | undefined,
  by?: string | undefined,
): Take | undefined => {
  if (standingTake(view.history) === undefined) return undefined;
  const from = instantMs(since) ?? Number.NEGATIVE_INFINITY;
  const happened = latestEventMs(view);
  return takesOf(view.history).findLast(take => {
    const at = instantMs(take.at) ?? 0;
    return at > from && at >= happened && (by === undefined || take.by === by);
  });
};
