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

/**
 * Whether the yes of the plan version that stands was given by a limited device (or a device that gave it without the passkey asked each time)
 * AND the owner has not since moved the task into `work` from a caller that may start ferrets. That later move is the owner's own start, so it
 * ends the hold: without it a limited yes would stay a dead end until a new plan version. A move by a lead ferret, by the daemon or by a limited
 * device does not end it, and a move made BEFORE the yes does not either. Exported for the words the lead is told (PR 4747).
 */
export function yesIsFromLimitedDevice(task: StartAuthorityTask): boolean {
  const version = task.work?.spec?.version;
  if (version === undefined) return false;
  const approved = [...task.history]
    .reverse()
    .find(event => event.type === 'spec-approved' && event.version === version);
  // The yes of the version that stands is not among the events read (a task is read with its newest events of the kinds that count, so an
  // old one can fall off): a plan with the owner's yes whose event is not found reads as held, never as a full device's yes. Only a later
  // move by the owner can lift it, as below.
  const heldWhenNotFound = approved === undefined && task.work?.spec?.approved?.via === 'owner';
  const limited = approved !== undefined && approved.actor.kind === 'owner' && approved.actor.via === 'limited-device';
  if (!limited && !heldWhenNotFound) return false;
  const after = approved?.seq ?? 0;
  return !task.history.some(
    event =>
      event.seq > after &&
      event.type === 'staged' &&
      event.to === 'work' &&
      event.actor.kind === 'owner' &&
      event.actor.via !== 'limited-device',
  );
}

/**
 * The reason a task may not be started, or `undefined` when whoever put it into `work` may start ferrets. A plan approved by a limited device
 * stays that way for the version that stands: a lead moving the task into `work` later (a waiting task, a task with a Plans part) does not launder
 * it, and the owner moving it from a caller that may start ferrets does.
 */
export function startAuthorityRefusal(task: StartAuthorityTask): string | undefined {
  if (yesIsFromLimitedDevice(task)) return WAITS_FOR_THE_OWNER;
  const decisive = [...task.history]
    .reverse()
    .find(
      event =>
        (event.actor.kind !== 'daemon' || event.actor.ferret !== undefined) &&
        ((event.type === 'staged' && event.to === 'work') || event.type === 'triaged' || event.type === 'created'),
    );
  if (decisive === undefined) return 'nothing records who moved it into work, so no ferret is started for it';
  if (decisive.actor.kind === 'owner' && decisive.actor.via === 'limited-device') return WAITS_FOR_THE_OWNER;
  return undefined;
}
