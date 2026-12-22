import type { Instant } from '@ferretry/std';
import { moveTo, type Task } from '../../../contract/index.ts';
import { withEvent } from '../board/task-actions.ts';
import { isFinished } from './finished.ts';
import { isOrderedKind } from './holder-action.ts';
import { isOpen, keyOf, nextIntentId } from './intent.ts';
import { isPastDeadline } from './scheduler.ts';
import { deadlineOf, stateOfTask, type WorkTask } from './to-scheduler.ts';
import type { SchedulerState } from './types.ts';

/** The states a task has left the schedule from, or delivered at: no deadline is judged there (the finished ones are `isFinished`'s). */
const UNJUDGED: readonly SchedulerState[] = ['built', 'proving', 'parked', 'failed'];

/**
 * The state a deadline is judged at, read through the scheduler's own mapping. A `stalled` task is judged whatever it will
 * return to (the mapping calls one that returns elsewhere `parked`, which is somebody else's phase for CAPACITY, not for a deadline).
 */
const judgedState = (task: WorkTask): SchedulerState =>
  task.work.stage === 'stalled' ? 'stalled' : stateOfTask(task, false);

/** Whether the task's own deadline is behind `now`, whatever its stage: the one clock reading (Part D's `isPastDeadline`). Total. */
export const pastDeadline = (task: WorkTask, now: Instant): boolean => isPastDeadline(deadlineOf(task), now);

/** Whether this task's deadline has passed at `now` while it is unfinished: the task fails. Total: a deadline that is no instant fails nothing. */
export const deadlineLapsed = (task: WorkTask, now: Instant): boolean => {
  const state = judgedState(task);
  return !isFinished({ state }) && !UNJUDGED.includes(state) && pastDeadline(task, now);
};

/** The irreversible deadline write uses only the row. Moves to failed do not depend on triage or discovery. */
export const failWrite = (task: WorkTask, now: Instant, stop?: { readonly config: string }): Task | null => {
  if (!deadlineLapsed(task, now)) return null;
  const { work } = task;
  const move = moveTo(work.stage, 'failed', {
    kind: work.kind,
    needsDiscovery: false,
    splits: false,
    hasProvenCheck: false,
    discoveryCleared: false,
    resumeTo: work.resumeTo ?? null,
    quick: false,
  });
  // The shared move table permits failed from every active unfinished stage.
  if (!move.ok) throw new Error(move.error.reason);
  const { resumeTo: _resumeTo, ...rest } = work;
  // The stop the failed task's work is owed is committed in THIS write (never derived later from what is still held): it closes only when the
  // reconciler has stopped the helper and the takers have stopped the rounds. A task that already holds an open START, CONTINUE or LEAD intent has
  // it SUPERSEDED by the stop (the next id, so the old key is never reused): the old key's ferret is no longer named by an open intent, so the
  // orphan sweep undoes it, and the stop it owed is never lost behind the intent it replaced. An open stop is kept as it is.
  const owed =
    stop !== undefined &&
    !(isOpen(work.intent) && work.intent.kind === 'stop') &&
    (task.assignee !== null || isOrderedKind(work.kind))
      ? ({
          intent: {
            id: nextIntentId(work.intent),
            kind: 'stop',
            key: keyOf('stop', task.id, nextIntentId(work.intent)),
            ...(task.assignee === null ? {} : { ferret: task.assignee }),
            config: stop.config,
            attempt: 0,
          },
        } as const)
      : {};
  return withEvent(
    { ...task, work: { ...rest, ...owed, stage: move.value } },
    { type: 'note', text: `Deadline ${work.deadline} passed; failed as of ${now}.` },
    { now, actor: { kind: 'daemon' } },
  );
};
