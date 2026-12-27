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
  openNonCardBlocks,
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
  /** Whether a question waits for the owner now; absent: any open ask does (the old rule). */
  readonly ownerWaits?: boolean;
  /** Whether the built task was looked at by somebody else (`review-words.ts`); absent: nothing to say. */
  readonly review?: 'not-reviewed' | undefined;
  /** A round run is on it now (`round-runs.ts`): at work it stands under Doing. */
  readonly onRounds?: boolean | undefined;
}

/** The block kinds that wait for the owner himself: a task held only by these is waiting for him, it is not "blocked". */
const OWNER_BLOCK_KINDS: ReadonlySet<string> = new Set(['decision', 'owner-action', 'approval']);

export const workViewFacts = (
  task: Task,
  inputs: WorkViewInputs,
): Pick<TaskView, 'lane' | 'badges' | 'effectiveTopic'> => {
  const dropped = task.dropped !== null;
  const world = openNonCardBlocks(task);
  // A task that only waits for the owner reads "needs you" and never "blocked": what holds it back is him, not something that is stuck.
  const ownerBlock = world.some(block => OWNER_BLOCK_KINDS.has(block.kind));
  const stuck = world.some(block => !OWNER_BLOCK_KINDS.has(block.kind));
  return {
    lane: workLaneOfTask({ work: task.work, assignee: task.assignee, onRounds: inputs.onRounds }),
    badges: [
      ...workBadges({
        stage: task.work.stage,
        dropped,
        hasDeadline: task.work.deadline !== undefined,
        blocked: inputs.blockedBy.length > 0 || stuck,
        dangling: inputs.dangling,
        asksOwner: (inputs.ownerWaits ?? inputs.openAsks.length > 0) || ownerBlock,
        review: inputs.review,
      }),
    ],
    effectiveTopic: effectiveTopicOf(task, inputs.index),
  };
};
