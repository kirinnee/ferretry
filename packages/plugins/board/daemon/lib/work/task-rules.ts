/**
 * What the old task actions do to a task that carries a `work` block. The stage is the one fact its lane is derived from,
 * so an action that used to edit a lane or mark the task dropped has to say what it does to the stage, or be refused.
 * Pure: each takes a task and returns a task (or a sentence).
 */
import { BoardError } from '../board/errors.ts';
import { formatTaskRef, isTerminalStage, type Task } from '../../../contract/index.ts';

/**
 * A task dropped by the existing `drop`: a Work task is finished at stage `dropped` (lane Done, badge dropped) in the same
 * write that records the old `dropped` reason, so the stage, the lane and the badge can never disagree. A live proof
 * ends with the task (a proof is live only on a built one). A task with no block is returned as it came.
 *
 * Part A's rule is asked, never copied: a task at a TERMINAL stage (done, superseded, dropped) is finished for good and
 * nothing moves it any more, so dropping it is refused with a sentence. A failed, proven, parked or stalled task may drop.
 */
export const stageDropped = (task: Task): Task => {
  if (task.work === undefined) return task;
  if (isTerminalStage(task.work.stage))
    throw new BoardError(
      'invalid',
      `${formatTaskRef(task)} is ${task.work.stage}: a finished task is not dropped (a new task is a new task)`,
    );
  const { proof: _ended, ...work } = task.work;
  return { ...task, work: { ...work, stage: 'dropped' } };
};

/**
 * A lane edit (a move, a reopen) of a Work task is refused: its lane is derived from its stage, so editing the lane would
 * change nothing but the history. The stage moves arrive with the next Work piece.
 */
export const refuseLaneEdit = (task: Task, doing: string): void => {
  if (task.work !== undefined)
    throw new BoardError(
      'invalid',
      `${formatTaskRef(task)} is a Work task: its lane follows its stage, so it cannot be ${doing} by lane`,
    );
};

/** A task put under another stands in that task's topic: the topic it held on its own is cleared with the move. */
export const withoutOwnTopic = (task: Task): Task => {
  if (task.work?.topic === undefined) return task;
  const { topic: _own, ...work } = task.work;
  return { ...task, work };
};
