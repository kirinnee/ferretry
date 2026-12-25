import { type TaskView, workLaneStaleAfterMs } from '@ferretry/plugin-board/contract';
import { instantMs } from './time.ts';

/** A task the way up remembers as stuck, as it is asked about again: its key, since when, and the lane it stood in. */
export interface RememberedTask {
  readonly key: string;
  readonly since: string;
  readonly lane: string | undefined;
}

/**
 * Whether a remembered card has NOT moved. The board counts a reminder that wakes the focused ferret as a touch, so a task whose
 * ferret answers every reminder and moves nothing turns `active` for two hours and is no longer `stale`: that must not make the
 * way up forget it. The CARD itself moved only when it is closed or dropped, stands in another lane than when it was first
 * seen stuck, is blocked, or has an event of its own in its history after the Warden first saw it stuck. Anything the Warden
 * cannot read as "unmoved" counts as moved: forgetting is the quiet side.
 */
export const cardUnmoved = (card: TaskView, remembered: Pick<RememberedTask, 'since' | 'lane'>): boolean => {
  const since = instantMs(remembered.since);
  if (since === undefined) return false;
  if (card.dropped !== null || workLaneStaleAfterMs(card.lane) === null) return false;
  if (remembered.lane !== undefined && card.lane !== remembered.lane) return false;
  if (card.blockedBy.length > 0 || card.blocked !== null) return false;
  return card.history.every(event => (instantMs(event.at) ?? Number.POSITIVE_INFINITY) <= since);
};
