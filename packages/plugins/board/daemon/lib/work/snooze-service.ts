/**
 * Putting a task to sleep and waking it: the rules `fy task snooze` and `fy task wake` call. Pure over a task and the instant: each
 * answers the task to write or throws the refusal.
 *
 * A snooze delays work, so it may not be a quiet way around the owner: a ferret needs the owner's own words for a task the owner asked
 * for, and may never put one to sleep for longer than two weeks. Built work does not sleep: it is proved and released all the same.
 */
import {
  formatTaskRef,
  isTerminalStage,
  MAX_FERRET_SNOOZE_MS,
  type SnoozeEnd,
  type Task,
  type TaskActionRequest,
  type TaskActor,
  type WorkSnooze,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { taskAskedBy } from '../board/origin.ts';

type SnoozeRequest = Extract<TaskActionRequest, { action: 'snooze' }>;

/** Who set it. A caller on the admin token may be a ferret without its credential: it is held to a ferret's rules. */
const setBy = (actor: TaskActor): WorkSnooze['by'] => {
  if (actor.kind === 'ferret') return { kind: 'ferret', ferret: actor.ferret, name: actor.name };
  if (actor.kind === 'owner' && actor.via !== 'admin-token') return { kind: 'owner' };
  return { kind: 'ferret', ferret: 'admin-token', name: 'somebody at this computer' };
};

const timeOf = (end: SnoozeEnd): readonly number[] => (end.kind === 'time' ? [Date.parse(end.at)] : []);

const requireFerretMay = (task: Task, request: SnoozeRequest, now: number): void => {
  const ref = formatTaskRef(task);
  if ((task.askedBy ?? taskAskedBy(task)) === 'person' && request.asked === undefined)
    throw new BoardError(
      'forbidden',
      `the owner asked for ${ref}: say with --asked which words of the owner put it off and where they said them, or use \`fy task depend\` for work it needs, or ask the owner`,
    );
  // The first end wakes it, so the nearest time is the longest it can sleep.
  const nearest = Math.min(...request.ends.flatMap(timeOf));
  if (Number.isFinite(nearest) && nearest - now > MAX_FERRET_SNOOZE_MS)
    throw new BoardError('forbidden', `${ref} would sleep longer than 14 days: ask the owner`);
};

/** The snooze to store on the task. It replaces the one it has. */
export const snoozeFor = (
  task: Task,
  request: SnoozeRequest,
  context: { readonly now: string; readonly actor: TaskActor; readonly hasTask: (id: string) => boolean },
): WorkSnooze => {
  const ref = formatTaskRef(task);
  const now = Date.parse(context.now);
  if (isTerminalStage(task.work.stage))
    throw new BoardError('invalid', `${ref} is finished: there is nothing to put off`);
  const { snooze: _awake, ...work } = task.work;
  if (['built', 'proving'].includes(workLaneOfTask({ work, assignee: task.assignee })))
    throw new BoardError('invalid', `${ref} is built already: only work that is not built yet can sleep`);
  for (const end of request.ends) {
    if (end.kind === 'time' && Date.parse(end.at) <= now)
      throw new BoardError('invalid', `the time ${end.at} has passed: name a time ahead`);
    if (end.kind === 'done' && end.task === task.id) throw new BoardError('invalid', `${ref} cannot wait for itself`);
    if (end.kind === 'done' && !context.hasTask(end.task))
      throw new BoardError('not-found', `there is no task &${end.task} on this computer to wait for`);
  }
  const by = setBy(context.actor);
  if (by.kind === 'ferret') requireFerretMay(task, request, now);
  return {
    since: context.now,
    by,
    why: request.why,
    ...(request.asked === undefined ? {} : { asked: request.asked }),
    ends: [...request.ends],
  };
};

/** The task's work without its snooze. */
export const awake = (task: Task): Task['work'] => {
  const { snooze, ...work } = task.work;
  if (snooze === undefined) throw new BoardError('invalid', `${formatTaskRef(task)} is not snoozed`);
  return work;
};
