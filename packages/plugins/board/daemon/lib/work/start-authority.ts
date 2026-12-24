/**
 * WHO MAY LEAD THE SCHEDULER TO START A FERRET (Work wiring E6h item 6): the scheduler starts a helper for a task only when the move that put the
 * task into `work` was made by someone entitled to start ferrets: the owner, a ferret, the daemon acting for one, or a device holding
 * `fleet.configure`. A device holding only `fleet.use` is recorded as `owner via limited-device` (`boardCaller`), so its move into `work` leads to
 * no start: the task waits, with the reason, until someone entitled moves it. Pure: it reads the task's own history, so it needs no new store.
 *
 * - The deciding event is the NEWEST `staged` move into `work` that is not the scheduler's own, a daemon act with no ferret behind it (a capacity resume by the scheduler is the daemon moving a
 *   stalled task back, and must never launder the move that first put it there), else the task's `triaged` record, else its creation.
 * - A task with no such event is unattributable: it waits too. Nothing here is a guess.
 */
import type { Task } from '../../../contract/index.ts';

/**
 * The ONE sentence a task says when its yes or its move came from a caller that may not start ferrets: a device without `fleet.configure`, or a
 * device that holds it but gave the yes without the passkey this computer asks for each time (`stepUpOnActions`). The same words stand wherever
 * the owner reads it (the agenda and the task page).
 */
export const NOT_STARTED_BY_ITSELF =
  'approved or moved from a device that may not start ferrets, or without the passkey this computer asks for each time: it does not start by itself';

/** What the owner can do about it, said after `NOT_STARTED_BY_ITSELF` where the owner reads a task's waiting reason (a lead's own line says its own next step instead). */
const OWNER_STARTS_IT =
  'The owner starts it by moving it into work from a device that may start ferrets (`fy task stage <task> work`; if it already stands there, `parked` first)';

/** The two together: why it waits, and the one thing that really starts it. */
const WAITS_FOR_THE_OWNER = `${NOT_STARTED_BY_ITSELF}. ${OWNER_STARTS_IT}`;

/** What the start rule reads of a task: its history and the version of the plan that stands. */
export type StartAuthorityTask = Pick<Task, 'history' | 'id'> & { readonly work?: Task['work'] };

/** The words for a plan whose owner's yes is real but no longer among the events read: it waits all the same, and the owner's way out is unchanged. */
const RECORD_TOO_OLD = 'the record of who approved its plan is too old to be read here: it does not start by itself';

/** The owner's own start, from the host or a caller that may start ferrets: a move into work, or a ferret started on the task. */
export const isOwnersStart = (event: Task['history'][number]): boolean =>
  event.actor.kind === 'owner' &&
  event.actor.via !== 'limited-device' &&
  ((event.type === 'staged' && event.to === 'work') ||
    (event.type === 'assigned' && event.to !== null && event.handedDown === undefined));

/** `limited`: the yes of the version that stands was by a limited device; `unreadable`: it is the owner's yes but its event is not among those read. */
function holdOf(task: StartAuthorityTask): 'limited' | 'unreadable' | undefined {
  const version = task.work?.spec?.version;
  if (version === undefined) return undefined;
  const approved = [...task.history]
    .reverse()
    .find(event => event.type === 'spec-approved' && event.version === version);
  // A task is read with its newest events of the kinds that count, so an old yes can fall off: a plan with the owner's yes whose event is not
  // found is held, never read as a full device's yes. Only a later start by the owner can lift it, as below.
  const kind =
    approved === undefined
      ? task.work?.spec?.approved?.via === 'owner'
        ? 'unreadable'
        : undefined
      : approved.actor.kind === 'owner' && approved.actor.via === 'limited-device'
        ? 'limited'
        : undefined;
  if (kind === undefined) return undefined;
  const after = approved?.seq ?? 0;
  return task.history.some(event => event.seq > after && isOwnersStart(event)) ? undefined : kind;
}

/**
 * Whether the yes of the plan version that stands still holds the start back: it was given by a limited device (or by a device that gave it
 * without the passkey asked each time), or it is the owner's but too old to be found, AND the owner has not since started the task from the
 * host or a caller that may start ferrets (a move into `work`, or a ferret started on it). That later start ends the hold: without it a
 * limited yes would stay a dead end until a new plan version. A move by a lead ferret, by the daemon or by a limited device does not end it,
 * and a move made BEFORE the yes does not either. The words the lead is told (`whoGoesOn`) ask the same.
 */
export function yesIsFromLimitedDevice(task: StartAuthorityTask): boolean {
  return holdOf(task) !== undefined;
}

/**
 * The reason a task may not be started, or `undefined` when whoever put it into `work` may start ferrets. A plan approved by a limited device
 * stays that way for the version that stands: a lead moving the task into `work` later (a waiting task, a task with a Plans part) does not launder
 * it, and the owner moving it from a caller that may start ferrets does.
 */
export function startAuthorityRefusal(task: StartAuthorityTask): string | undefined {
  const hold = holdOf(task);
  if (hold === 'limited') return WAITS_FOR_THE_OWNER;
  if (hold === 'unreadable') return `${RECORD_TOO_OLD}. ${OWNER_STARTS_IT}`;
  const decisive = [...task.history]
    .reverse()
    .find(
      event =>
        (event.actor.kind !== 'daemon' || event.actor.ferret !== undefined) &&
        ((event.type === 'staged' && event.to === 'work') ||
          event.type === 'triaged' ||
          event.type === 'created' ||
          isOwnersStart(event)),
    );
  if (decisive === undefined) return 'nothing records who moved it into work, so no ferret is started for it';
  if (decisive.actor.kind === 'owner' && decisive.actor.via === 'limited-device') return WAITS_FOR_THE_OWNER;
  return undefined;
}
