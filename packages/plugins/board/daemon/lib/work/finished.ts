/**
 * Which cards still count. A finished card holds nothing back and is waiting on nothing, so it is left out of
 * every "how many cards would this free" count and is never scheduled. A card is finished when it is done or has ONE of the
 * ends that leave a task unbuilt (`UNBUILT_ENDS`: failed, dropped, superseded): one list, shared with the board's lanes.
 */
import { type CardStage, UNBUILT_ENDS } from '../../../contract/index.ts';
import type { SchedulerCard } from './types.ts';

export function isFinished(card: Pick<SchedulerCard, 'state'>): boolean {
  return card.state === 'done' || UNBUILT_ENDS.has(card.state as CardStage);
}
