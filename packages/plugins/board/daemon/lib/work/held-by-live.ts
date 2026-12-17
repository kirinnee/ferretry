/**
 * The tasks a LIVE ferret still holds that the open board no longer lists (Work wiring E5).
 *
 * WHY: a task that failed, was superseded or was dropped is closed, so the open-board scan leaves it out, yet the ferret that
 * was working it keeps running until it stops. That ferret still takes a slot: capacity counts ferrets, not stages. Without
 * these tasks the scheduler would see the slot free the moment the deadline fired and hand it to the next task while the
 * failed one's ferret is still running.
 *
 * It reads by FERRET (`ferretPage`, the index of what each ferret owns or is assigned), never the whole closed board, and
 * keeps only the tasks that are assigned to a live ferret and ended without shipping. It is bounded: at most
 * {@link MAX_PAGES} pages are read, and a board that has more says so (the caller warns) rather than reading on without end.
 */
import { type Task, type TaskId, UNBUILT_ENDS } from '../../../contract/index.ts';
import type { BoardStore } from '../board/index.ts';

export const MAX_PAGES = 20;
/** The most ferrets one `ferretPage` call names. */
const FERRETS_PER_CALL = 32;

export interface HeldByLive {
  readonly tasks: readonly Task[];
  /** The page budget ran out before every task was read. */
  readonly truncated: boolean;
}

/** A Work task that was cut off from work: dropped, or ended failed or superseded. A task with no Work block is not the scheduler's. */
const cut = (task: Task): boolean =>
  task.work !== undefined && (task.dropped !== null || UNBUILT_ENDS.has(task.work.stage));

export async function heldByLive(
  store: Pick<BoardStore, 'ferretPage'>,
  live: ReadonlySet<string>,
  known: ReadonlySet<TaskId>,
): Promise<HeldByLive> {
  const names = [...live].sort();
  const found = new Map<TaskId, Task>();
  let pages = 0;
  for (let from = 0; from < names.length; from += FERRETS_PER_CALL) {
    const batch = names.slice(from, from + FERRETS_PER_CALL);
    let after: TaskId | undefined;
    do {
      if (pages >= MAX_PAGES) return { tasks: [...found.values()], truncated: true };
      pages += 1;
      const page = await store.ferretPage(batch, { limit: 50, ...(after === undefined ? {} : { after }) });
      for (const task of page.cards) {
        if (!known.has(task.id) && cut(task) && task.assignee !== null && live.has(task.assignee)) {
          found.set(task.id, task);
        }
      }
      after = page.next ?? undefined;
    } while (after !== undefined);
  }
  return { tasks: [...found.values()], truncated: false };
}
