import { isTake, type StandsWhy, type TaskView, workLaneStaleAfterMs } from '@ferretry/plugin-board/contract';
import { instantMs } from './time.ts';

/** A task the way up remembers as stuck, as it is asked about again: its key and since when the Warden has seen it stuck. */
export interface RememberedTask {
  readonly key: string;
  readonly since: string;
}

/**
 * When the newest event of a card's own history happened, in epoch milliseconds: every real move of a card leaves one (staged,
 * assigned, blocked, a note, a rewritten status), and that a ferret says it has it is none. An instant that cannot be read counts as "now and after everything", so the
 * card reads as moved: forgetting is the quiet side.
 */
export const latestEventMs = (card: Pick<TaskView, 'history'>): number =>
  Math.max(
    ...card.history.filter(event => !isTake(event)).map(event => instantMs(event.at) ?? Number.POSITIVE_INFINITY),
  );

/** What keeps a card silent for a day at most, though nothing about it changes. */
const FOR_A_DAY: ReadonlySet<StandsWhy> = new Set(['busy', 'owner', 'world']);

/** Somebody is on it or was told, and nothing about the card has changed. */
const STILL_STUCK: ReadonlySet<StandsWhy> = new Set(['has-it', 'lead-told', ...FOR_A_DAY]);

/**
 * Whether a card waits for something now: it is not stuck any more, so it is forgotten and counts anew when that is over. One whose lead
 * was told, that a ferret says it has, whose ferret works on another one, or that waits for something with a day's end, is still the same
 * stuck thing.
 */
export const waitsNow = (stands: StandsWhy | undefined): boolean => stands !== undefined && !STILL_STUCK.has(stands);

/**
 * Whether a card stands for a reason that ends after a day, and has not been touched for longer than its lane lets it rest: it is
 * remembered from now on, so its lead hears of it when that day is over.
 */
export const pastItsTime = (card: TaskView, stands: StandsWhy | undefined, nowMs: number): boolean => {
  if (stands === undefined || !FOR_A_DAY.has(stands)) return false;
  const periodMs = workLaneStaleAfterMs(card.lane);
  const touched = instantMs(card.lastTouchedAt ?? card.createdAt);
  return periodMs !== null && touched !== undefined && nowMs - touched > periodMs;
};

/**
 * Whether a remembered card has NOT moved. The board counts a message that wakes the focused ferret as a touch, so a task whose
 * ferret answers and moves nothing turns `active` for two hours and is no longer `stale`: that must not make the
 * way up forget it. The CARD itself moved only when it is closed or dropped, waits for another task, or has an event of its own in its
 * history after the Warden first saw it stuck (a change of lane is one, and a new block). Anything the Warden cannot read as "unmoved" counts as
 * moved.
 */
export const cardUnmoved = (card: TaskView, remembered: Pick<RememberedTask, 'since'>): boolean => {
  const since = instantMs(remembered.since);
  if (since === undefined) return false;
  if (card.dropped !== null || workLaneStaleAfterMs(card.lane) === null) return false;
  if (card.blockedBy.length > 0) return false;
  return latestEventMs(card) <= since;
};
