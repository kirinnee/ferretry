/**
 * WHEN THE SCHEDULER STARTS A FERRET BY ITSELF. Two questions, and both need a yes.
 *
 * 1. IS THERE A YES TO THE WORK? An approved plan, the owner's own "no plan", or work that needs none (`specApproved`: tiny, stopping a harm, finding out,
 *    watching). A lead may move a task to work without it (docs/board.md "Only a lead moves a task"), and starts its ferrets itself then.
 * 2. WHO MOVED IT (Work wiring E6h item 6): the scheduler starts a helper for a task only when the move that put the
 * task into `work` was made by someone entitled to start ferrets: the owner, a ferret, the daemon acting for one, or a device holding
 * `fleet.configure`. A device holding only `fleet.use` is recorded as `owner via limited-device` (`boardCaller`), so its move into `work` leads to
 * no start: the task waits, with the reason, until someone entitled moves it. Pure: it reads the task's own history, so it needs no new store.
 *
 * - The deciding event is the NEWEST `staged` move into `work` that is not the scheduler's own, a daemon act with no ferret behind it (a capacity resume by the scheduler is the daemon moving a
 *   stalled task back, and must never launder the move that first put it there), else the task's `triaged` record, else its creation.
 * - A task with no such event is unattributable: it waits too. Nothing here is a guess.
 */
import { specApproved, type Task } from '../../../contract/index.ts';
import { onHisLeave } from './his-yes.ts';

/** The reason no ferret is started for a task, or `undefined`: there is a yes to the work, and whoever put it into `work` may start ferrets. */
export function startAuthorityRefusal(task: Task): string | undefined {
  const decisive = [...task.history]
    .reverse()
    .find(
      event =>
        (event.actor.kind !== 'daemon' || event.actor.ferret !== undefined) &&
        ((event.type === 'staged' && event.to === 'work') || event.type === 'triaged' || event.type === 'created'),
    );
  if (decisive === undefined) return 'nothing records who moved it into work, so no ferret is started for it';
  if (decisive.actor.kind === 'owner' && decisive.actor.via === 'limited-device')
    return 'it was moved into work from a device that may not start ferrets (it lacks fleet.configure): the owner or a lead moves it again';
  if (!specApproved(task.work) && !onHisLeave(task))
    return `the owner has not said yes to its plan, so the Board starts nobody on it by itself (its lead may: fy new --task ${task.id})`;
  return undefined;
}
