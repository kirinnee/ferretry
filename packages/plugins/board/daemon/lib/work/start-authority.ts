/**
 * WHEN THE SCHEDULER STARTS A FERRET BY ITSELF. Two questions, and both need a yes.
 *
 * 1. IS THERE A YES TO THE WORK THAT STILL COUNTS (`yesThatCounts`)? An approved plan, the owner's own "no plan", a tiny task, stopping a harm; finding
 *    out and watching change nothing and need none. A yes to a deed serves once, and a task nobody triaged has none. A lead may move a task to work
 *    without it (docs/board.md "Only a lead moves a task"), and starts its ferrets itself then. A part is tiny because the task above it was triaged, so
 *    it stands on the yes of that one.
 * 2. WHO MOVED IT (Work wiring E6h item 6): the scheduler starts a helper for a task only when the move that put the
 * task into `work` was made by someone entitled to start ferrets: the owner, a ferret, the daemon acting for one, or a device holding
 * `fleet.configure`. A device holding only `fleet.use` is recorded as `owner via limited-device` (`boardCaller`), so its move into `work` leads to
 * no start: the task waits, with the reason, until someone entitled moves it. It reads the task's own history, so it needs no new store.
 *
 * - The deciding event is the NEWEST `staged` move into `work` that is not the scheduler's own, a daemon act with no ferret behind it (a capacity resume by the scheduler is the daemon moving a
 *   stalled task back, and must never launder the move that first put it there), else the task's `triaged` record, else its creation.
 * - A task with no such event is unattributable: it waits too. Nothing here is a guess.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import { yesThatCounts } from './his-yes.ts';

/** Why there is no yes to the work, or `undefined`: there is one, or it needs none. */
const noYes = (task: Task): string | undefined => {
  const { kind, triage, spec } = task.work;
  if (kind === 'find-out' || kind === 'watch' || yesThatCounts(task, 'work') !== undefined) return undefined;
  if (spec?.approved !== undefined) return 'the yes to it was used when it was built, and it went back since';
  return triage === undefined ? 'nobody triaged it' : 'the owner has not said yes to its plan';
};

/** The same with the tasks it is a part of, up to the first one that stands on a yes of its own. */
const noYesFor = async (task: Task, read: (id: TaskId) => Promise<Task | undefined>): Promise<string | undefined> => {
  const seen = new Set<string>();
  for (let at = task; ; ) {
    const missing = noYes(at);
    if (missing !== undefined)
      return at === task ? missing : `it is a part of ${formatTaskRef(at)}, and there ${missing}`;
    const { origin } = at.work;
    if (origin?.kind !== 'part' || yesThatCounts(at, 'work') !== 'tiny') return undefined;
    seen.add(at.id);
    const above = seen.has(origin.of) ? undefined : await read(origin.of);
    if (above === undefined) return `${formatTaskRef({ id: origin.of })}, which it is a part of, cannot be read`;
    // Put away, or joined into another task: the yes to its plan went with it.
    if (above.dropped !== null) return `${formatTaskRef(above)}, which it is a part of, was put away`;
    at = above;
  }
};

/** The reason no ferret is started for a task, or `undefined`: there is a yes to the work, and whoever put it into `work` may start ferrets. */
export async function startAuthorityRefusal(
  task: Task,
  read: (id: TaskId) => Promise<Task | undefined>,
): Promise<string | undefined> {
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
  const missing = await noYesFor(task, read);
  return missing === undefined
    ? undefined
    : `${missing}, so the Board starts nobody on it by itself (its lead may: fy new --task ${task.id})`;
}
