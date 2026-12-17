/**
 * Who holds a slot, read from the store (Work wiring E5): the Work tasks the LIVE ferrets are assigned, whatever became of
 * them (closed, dropped or archived), ONE PER FERRET PER PROJECT.
 *
 * WHY per project: a slot is a ferret working in a project, so a ferret assigned Work in two projects fills one slot in each.
 * One task per ferret would show only one of them and let the other project assign past its cap. The read is
 * ASSIGNEE-only (never what a ferret merely owns), goes through `tasks_work_assignee`, and never answers part of the roster:
 * a ferret whose projects do not fit one bounded read, or a task that cannot be read, is refused, not skipped.
 */
import type { Task } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../../lib/board/index.ts';

/** Ferrets one statement names (one probe each). */
const HELD_CHUNK = 25;
/** Projects one ferret may hold Work in for the read to be whole; a ferret over it is refused, never cut short. */
const HELD_PROJECTS = 64;

/** One representative Work task of a ferret in a project (its lowest id), by assignee and id. */
export interface HeldRow {
  readonly assignee: string;
  readonly id: string;
}

/**
 * One Work task per named ferret per project it holds Work in: the ids from `tasks_work_assignee`, grouped by project, a
 * bounded probe per ferret (one more row than {@link HELD_PROJECTS}, so a ferret over the bound is seen). `count` ferrets,
 * one mark each.
 */
export const workHeldSql = (count: number): string =>
  Array.from(
    { length: count },
    () =>
      `SELECT assignee, id FROM (SELECT assignee, min(id) AS id FROM tasks WHERE assignee = ? AND stage IS NOT NULL GROUP BY project LIMIT ${HELD_PROJECTS + 1})`,
  ).join(' UNION ALL ');

/** What the read needs of the store: the statement, the rows by id, and the join of those rows into tasks. */
export interface WorkHeldPort<Row> {
  readonly held: (sql: string, params: readonly string[]) => Promise<readonly HeldRow[]>;
  readonly rowsOf: (ids: readonly string[]) => Promise<readonly Row[]>;
  readonly join: (
    rows: readonly Row[],
  ) => Promise<{ readonly tasks: readonly Task[]; readonly unreadable: readonly { readonly id: string }[] }>;
}

export async function workHeldBy<Row>(ferrets: readonly string[], port: WorkHeldPort<Row>): Promise<readonly Task[]> {
  const names = [...new Set(ferrets)];
  const found: Task[] = [];
  for (let at = 0; at < names.length; at += HELD_CHUNK) {
    const chunk = names.slice(at, at + HELD_CHUNK);
    const held = await port.held(workHeldSql(chunk.length), chunk);
    for (const name of chunk)
      if (held.filter(row => row.assignee === name).length > HELD_PROJECTS)
        throw new BoardUnavailableError(`ferret ${name} holds Work in more than ${HELD_PROJECTS} projects`);
    const { tasks, unreadable } = await port.join(await port.rowsOf([...new Set(held.map(row => row.id))]));
    if (unreadable.length > 0)
      throw new BoardUnavailableError(
        `a task a live ferret holds could not be read: ${unreadable.map(each => each.id).join(', ')}`,
      );
    found.push(...tasks);
  }
  return found;
}
