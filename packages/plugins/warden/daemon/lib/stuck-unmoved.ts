import { type TaskView, workLaneStaleAfterMs } from '@ferretry/plugin-board/contract';
import { instantMs } from './time.ts';

/** A task the way up remembers as stuck, as it is asked about again: its key and since when the Warden has seen it stuck. */
export interface RememberedTask {
  readonly key: string;
  readonly since: string;
}

/**
 * When the newest event of a card's own history happened, in epoch milliseconds: every real move of a card leaves one (staged,
 * assigned, blocked, a note, a rewritten status). An instant that cannot be read counts as "now and after everything", so the
 * card reads as moved: forgetting is the quiet side.
 */
export const latestEventMs = (card: Pick<TaskView, 'history'>): number =>
  Math.max(...card.history.map(event => instantMs(event.at) ?? Number.POSITIVE_INFINITY));

/** Whether a card has not been touched for longer than its lane lets it rest. */
export const pastItsTime = (card: TaskView, nowMs: number): boolean => {
  const periodMs = workLaneStaleAfterMs(card.lane);
  const touched = instantMs(card.lastTouchedAt ?? card.createdAt);
  return periodMs !== null && touched !== undefined && nowMs - touched > periodMs;
};

/**
 * Whether a remembered card has NOT moved. The board counts a message that wakes the focused ferret as a touch, so a task whose
 * ferret answers and moves nothing turns `active` for two hours and is no longer `stale`: that must not make the
 * way up forget it. The CARD itself moved only when it is closed or dropped, is blocked, or has an event of its own in its
 * history after the Warden first saw it stuck (a change of lane is one). Anything the Warden cannot read as "unmoved" counts as
 * moved.
 */
export const cardUnmoved = (card: TaskView, remembered: Pick<RememberedTask, 'since'>): boolean => {
  const since = instantMs(remembered.since);
  if (since === undefined) return false;
  if (card.dropped !== null || workLaneStaleAfterMs(card.lane) === null) return false;
  if (card.blockedBy.length > 0 || card.blocked !== null) return false;
  return latestEventMs(card) <= since;
};
