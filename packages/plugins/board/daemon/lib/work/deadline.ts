import { type Instant, InstantSchema } from '@ferretry/std';
import { moveTo, type Task } from '../../../contract/index.ts';
import { withEvent } from '../board/task-actions.ts';
import { isPastDeadline } from './scheduler.ts';
import type { WorkTask } from './to-scheduler.ts';

/** Every active unfinished stage; parked tasks have left the schedule and make milestones are already delivered. */
const ACTIVE_STAGES: readonly string[] = ['triage', 'discovery', 'spec', 'plans', 'work', 'stalled'];

/** Whether this task's deadline has passed at `now` while it is unfinished: the task fails. Total: a deadline that is no instant fails nothing. */
export const deadlineLapsed = (task: WorkTask, now: Instant): boolean => {
  const { work } = task;
  if (task.dropped !== null || work.deadline === undefined || !ACTIVE_STAGES.includes(work.stage)) return false;
  const due = InstantSchema.safeParse(work.deadline);
  return due.success && isPastDeadline(due.data, now);
};

/** The irreversible deadline write uses only the row. Moves to failed do not depend on triage or discovery. */
export const failWrite = (task: WorkTask, now: Instant): Task | null => {
  if (!deadlineLapsed(task, now)) return null;
  const { work } = task;
  const move = moveTo(work.stage, 'failed', {
    kind: work.kind,
    needsDiscovery: false,
    splits: false,
    hasProvenCheck: false,
    discoveryCleared: false,
    resumeTo: work.resumeTo ?? null,
  });
  // The shared move table permits failed from every active unfinished stage.
  if (!move.ok) throw new Error(move.error.reason);
  const { resumeTo: _resumeTo, ...rest } = work;
  return withEvent(
    { ...task, work: { ...rest, stage: move.value } },
    { type: 'note', text: `Deadline ${work.deadline} passed; failed as of ${now}.` },
    { now, actor: { kind: 'daemon' } },
  );
};
