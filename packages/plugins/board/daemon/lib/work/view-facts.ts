/**
 * What a task's VIEW says about Work, derived at read time and never stored: its lane, its badges and its topic.
 * Pure: the caller hands over the category of the old lane and the derived blocks.
 */
import {
  type AskRef,
  type LaneCategory,
  type Task,
  type TaskId,
  type TaskView,
  workLaneOfOldLane,
  workBadges,
  workLaneOfTask,
  waitsOnWorld,
} from '../../../contract/index.ts';
import type { BoardIndex } from '../board/graph.ts';

/**
 * The agenda item a task belongs to: the topic stored on its TOP task (no parent). A child never stores its own, so a
 * value on one is ignored; a parent on another machine, a missing one, or a loop in `parent` ends the walk with `null`.
 */
export const effectiveTopicOf = (task: Task, index: BoardIndex): AskRef | null => {
  const seen = new Set<TaskId>();
  let current: Task | undefined = task;
  while (current !== undefined && !seen.has(current.id)) {
    if (current.parent === null) return current.work?.topic ?? null;
    seen.add(current.id);
    current = index.get(current.parent);
  }
  return null;
};

export interface WorkViewInputs {
  /** The category of the lane the task sits in, `undefined` when its board has no lanes this build knows. */
  readonly category: LaneCategory | undefined;
  readonly index: BoardIndex;
  /** The derived blocks: unfinished dependencies (`blockedBy`). */
  readonly blockedBy: TaskView['blockedBy'];
  /** A block waits on a task that is gone or ended without finishing (danglingBy). */
  readonly dangling: boolean;
  readonly openAsks: TaskView['openAsks'];
  /** The injected clock's instant: a snooze past it no longer parks the task. */
  readonly now: string;
}

/**
 * The snooze holds while the task is still in the lane it was snoozed in AND its deadline has not come: at the deadline
 * (`until <= now`, the same line `snooze` refuses a past time on) the task is woken, and reads as its lane says.
 */
/** Whether a snooze that ends at `until` still holds at `nowMs` (the deadline itself has woken the task). */
export const snoozeHolds = (until: string, nowMs: number): boolean => Date.parse(until) > nowMs;

export const isParked = (task: Task, now: string): boolean =>
  task.snoozed != null && task.snoozed.laneId === task.laneId && snoozeHolds(task.snoozed.until, Date.parse(now));

export const workViewFacts = (
  task: Task,
  inputs: WorkViewInputs,
): Pick<TaskView, 'lane' | 'badges' | 'effectiveTopic'> => {
  const dropped = task.dropped !== null;
  return {
    lane: workLaneOfTask(task) ?? workLaneOfOldLane(inputs.category, { parked: isParked(task, inputs.now), dropped }),
    badges: [
      ...workBadges({
        stage: task.work?.stage ?? null,
        dropped,
        hasDeadline: task.work?.deadline !== undefined,
        blocked: inputs.blockedBy.length > 0 || waitsOnWorld(task),
        dangling: inputs.dangling,
        asksOwner: inputs.openAsks.length > 0,
      }),
    ],
    effectiveTopic: effectiveTopicOf(task, inputs.index),
  };
};
