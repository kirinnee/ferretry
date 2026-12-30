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
  isOwnerBlock,
  isTerminalStage,
  openNonCardBlocks,
  unreadOf,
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

/** Of the tasks that came out of a Discovery, how many are still open: one that ended in any way is not. Nothing for a task with none. */
export const goesOnOf = (task: Task, index: BoardIndex): Pick<TaskView, 'goesOn'> => {
  const next = task.work.next ?? [];
  if (next.length === 0) return {};
  const open = next.filter(id => {
    const each = index.get({ id });
    return each !== undefined && each.dropped === null && !isTerminalStage(each.work.stage);
  });
  return { goesOn: { open: open.length, total: next.length } };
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

export const workViewFacts = (
  task: Task,
  inputs: WorkViewInputs,
): Pick<TaskView, 'lane' | 'badges' | 'effectiveTopic' | 'goesOn'> => {
  const dropped = task.dropped !== null;
  const world = openNonCardBlocks(task);
  // A task that only waits for the owner reads "needs you" and never "blocked": what holds it back is him, not something that is stuck.
  const ownerBlock = world.some(block => isOwnerBlock(block));
  // An owner-action wait is the owner's to do whatever a question says; only decision and approval follow Asks' word.
  const ownerAction = world.some(block => block.kind === 'owner-action');
  const stuck = world.some(block => !isOwnerBlock(block));
  return {
    lane: workLaneOfTask({ work: task.work, assignee: task.assignee, onRounds: inputs.onRounds }),
    badges: [
      ...workBadges({
        stage: task.work.stage,
        dropped,
        hasDeadline: task.work.deadline !== undefined,
        blocked: inputs.blockedBy.length > 0 || stuck,
        dangling: inputs.dangling,
        // Done says that nothing holds it: only a question Asks knows to be open now still waits (a block outlives one the owner put away).
        // Where Asks says whose turn it is, that word stands (a decision whose question lies with the ferret does not say "needs you"); without it, an open ask or an owner wait does.
        asksOwner:
          task.work.stage === 'done'
            ? inputs.ownerWaits === true
            : ownerAction || (inputs.ownerWaits ?? (inputs.openAsks.length > 0 || ownerBlock)),
        unread: unreadOf(task) !== undefined,
        review: inputs.review,
      }),
    ],
    effectiveTopic: effectiveTopicOf(task, inputs.index),
    ...goesOnOf(task, inputs.index),
  };
};
