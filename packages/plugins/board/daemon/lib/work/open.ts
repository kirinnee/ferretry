/**
 * Whether a block is still in the way (Work wiring E4). Pure: the caller hands over the facts of the task a block waits for.
 *
 * WHY the EVENT decides and not the kind: a kind is a label (`legal-review` is as good a kind as `build-after`); what frees a
 * block is the event it names in `freedBy`. A block on a task waits for something to happen to another task (`approved`, `built`,
 * `proven`, `done`, `released`, `merged`); any other event, and every block on the world, is freed by a person (`freedAt`).
 *
 * A block on a task that is gone, dropped, superseded or failed can never be freed by it: it is DANGLING, which still
 * holds the waiter back (it is never silently open) and is reported so the lead can remove it on purpose. So is a block on a
 * task that is SETTLED (a Work task at done) whose `approved`, `built` or `proven` never happened: it will not happen now.
 * `released` and `merged` can still arrive after done, so those stay open.
 */
import { BY_HAND_EVENT, type CardBlockEvent, isCardBlockEvent, kindOfUntil } from '../../../contract/index.ts';
import { defaultFreedBy } from './blocks.ts';

/** What happened to the task a block waits for, one flag per event the board can see. */
export type TargetEvents = Readonly<Record<CardBlockEvent, boolean>>;

export interface TargetFacts {
  /** The task ended without finishing its work (dropped, superseded, failed): nothing it did frees a waiter. */
  readonly ended: boolean;
  /** The task finished its work (a Work task at done): an event that has not happened by now, and is not a late one, never will. */
  readonly settled: boolean;
  readonly happened: TargetEvents;
}

/** The block as the rule reads it: its target, the event that frees it and whether a person already freed it. */
export interface BlockInput {
  readonly on: string | null;
  readonly freedBy: string;
  readonly freedAt?: string | undefined;
}

export type BlockStatus = 'open' | 'freed' | 'dangling';

/**
 * `freed` when a person freed it or its event has happened; `dangling` when its target is gone or ended; `open` otherwise.
 * `target` is `undefined` for a task the board cannot read (missing, another machine, quarantined).
 */
export const blockStatus = (block: BlockInput, target: TargetFacts | undefined): BlockStatus => {
  if (block.freedAt !== undefined) return 'freed';
  if (block.on === null) return 'open';
  if (target === undefined || target.ended) return 'dangling';
  if (!isCardBlockEvent(block.freedBy)) return 'open';
  if (target.happened[block.freedBy]) return 'freed';
  return target.settled && !LATE_EVENTS.has(block.freedBy) ? 'dangling' : 'open';
};

/** The events that can still arrive after a task is done: a release and a merge follow the work. */
const LATE_EVENTS: ReadonlySet<string> = new Set<CardBlockEvent>(['released', 'merged']);

/** Whether the block still holds its waiter back: open and dangling both do. */
export const isOpen = (block: BlockInput, target: TargetFacts | undefined): boolean =>
  blockStatus(block, target) !== 'freed';

/**
 * The event that frees a dependency: the one it names, else what its kind frees by default (a stored `until` of `shipped` or
 * `released` reads as `build-after` or `release-after`). A kind with no default has the by-hand event, which is no card event
 * and so never collides with one: a custom kind called `done` is freed by a person, not by a done target.
 */
export const freedEventOf = (until: string, freedBy: string | undefined): string =>
  freedBy ?? defaultFreedBy(kindOfUntil(until)) ?? BY_HAND_EVENT;
