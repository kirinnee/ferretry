/**
 * Which cards still count. A finished card holds nothing back and is waiting on nothing, so it is left out of
 * every "how many cards would this free" count and is never scheduled.
 */
import type { SchedulerCard, SchedulerState } from './types.ts';

const FINISHED: readonly SchedulerState[] = ['done', 'superseded', 'dropped'];

export function isFinished(card: Pick<SchedulerCard, 'state'>): boolean {
  return FINISHED.includes(card.state);
}
