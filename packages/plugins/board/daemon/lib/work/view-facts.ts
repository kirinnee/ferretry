/**
 * What a task's VIEW says about Work, derived at read time and never stored: its lane, its badges and its topic.
 * Pure: the caller hands over the derived blocks.
 */
import {
  type AskRef,
  type Task,
  type TaskId,
  type TaskView,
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
    if (current.parent === null) return current.work.topic ?? null;
    seen.add(current.id);
    current = index.get(current.parent);
  }
  return null;
};

export interface WorkViewInputs {
  readonly index: BoardIndex;
  /** The derived blocks: unfinished dependencies (`blockedBy`). */
  readonly blockedBy: TaskView['blockedBy'];
  /** A block waits on a task that is gone or ended without finishing (danglingBy). */
  readonly dangling: boolean;
  readonly openAsks: TaskView['openAsks'];
  /** Its loop runs now (told by Loops): the lane is Doing though no ferret is assigned. */
  readonly running?: boolean;
}

export const workViewFacts = (
  task: Task,
  inputs: WorkViewInputs,
): Pick<TaskView, 'lane' | 'badges' | 'effectiveTopic'> => {
  const dropped = task.dropped !== null;
  return {
    lane: workLaneOfTask(inputs.running === true ? { work: task.work, assignee: task.assignee, running: true } : task),
    badges: [
      ...workBadges({
        stage: task.work.stage,
        dropped,
        hasDeadline: task.work.deadline !== undefined,
        blocked: inputs.blockedBy.length > 0 || waitsOnWorld(task),
        dangling: inputs.dangling,
        asksOwner: inputs.openAsks.length > 0,
      }),
    ],
    effectiveTopic: effectiveTopicOf(task, inputs.index),
  };
};
