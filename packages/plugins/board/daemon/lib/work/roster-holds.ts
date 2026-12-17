/**
 * The tasks that stand for the LIVE FERRETS the open board does not show (Work wiring E5).
 *
 * WHY the roster, not the tasks: a slot is one live ferret working in the project. A ferret keeps running after its task
 * failed, was superseded, was dropped, finished or was archived, and it holds its slot until it stops, so capacity is counted
 * from who is alive and then mapped to tasks to learn the project: never from tasks to assignees. The open board already shows
 * every ferret that is assigned an open task; a live ferret with none stands in by ONE Work task it is assigned, closed or
 * archived, read by assignee alone (`BoardStore.workHeldBy`). One probe per ferret however many cards it has held, and a read
 * that cannot answer for the whole roster throws, so a plan is never made on part of it.
 */
import type { Task } from '../../../contract/index.ts';
import type { BoardStore } from '../board/index.ts';

export async function rosterHolds(
  store: Pick<BoardStore, 'workHeldBy'>,
  live: ReadonlySet<string>,
  open: readonly Task[],
): Promise<readonly Task[]> {
  const shown = new Set(
    open.flatMap(task => (task.work !== undefined && task.assignee !== null ? [task.assignee] : [])),
  );
  const unseen = [...live].filter(ferret => !shown.has(ferret)).sort();
  if (unseen.length === 0) return [];
  const held = await store.workHeldBy(unseen);
  // A ferret that was not asked for, or one that is not live, never holds a slot whatever the store answered.
  return held.filter(task => task.assignee !== null && live.has(task.assignee) && !shown.has(task.assignee));
}
