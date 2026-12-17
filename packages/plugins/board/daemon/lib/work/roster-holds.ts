/**
 * The tasks that stand for the LIVE FERRETS' slots the open board does not show (Work wiring E5).
 *
 * WHY the roster, not the tasks: a slot is one live ferret working in a PROJECT. A ferret keeps running after its task failed,
 * was superseded, was dropped, finished or was archived, and it holds its slot until it stops, so capacity is counted from who
 * is alive and then mapped to tasks to learn the project: never from tasks to assignees. The open board already shows each
 * (ferret, project) pair that has an open Work task assigned; for every OTHER project a live ferret has Work in, the store
 * returns one representative task, closed or archived, read by assignee alone (`BoardStore.workHeldBy`). A ferret in two
 * projects thus fills a slot in each, and counts once on the machine. A read that cannot answer for the whole roster throws,
 * so a plan is never made on part of it.
 */
import type { Task } from '../../../contract/index.ts';
import type { BoardStore } from '../board/index.ts';

const pairOf = (ferret: string, project: string): string => `${ferret}\u0000${project}`;

export async function rosterHolds(
  store: Pick<BoardStore, 'workHeldBy'>,
  live: ReadonlySet<string>,
  open: readonly Task[],
): Promise<readonly Task[]> {
  if (live.size === 0) return [];
  const shown = new Set(
    open.flatMap(task =>
      task.work !== undefined && task.assignee !== null ? [pairOf(task.assignee, task.projectId)] : [],
    ),
  );
  const held = await store.workHeldBy([...live].sort());
  const seen = new Set<string>();
  // A ferret that is not live never holds a slot whatever the store answered; a pair the open board shows is already counted.
  return held.filter(task => {
    if (task.assignee === null || !live.has(task.assignee)) return false;
    const pair = pairOf(task.assignee, task.projectId);
    if (shown.has(pair) || seen.has(pair)) return false;
    seen.add(pair);
    return true;
  });
}
