/**
 * Who holds a slot, read from the store (Work wiring E5): the Work tasks the LIVE ferrets are assigned, whatever became of
 * them (closed, dropped or archived), ONE PER FERRET PER PROJECT.
 *
 * WHY per project: a slot is a ferret working in a project, so a ferret assigned Work in two projects fills one slot in each.
 * One task per ferret would show only one of them and let the other project assign past its cap. The read is
 * ASSIGNEE-only (never what a ferret merely owns), goes through `tasks_work_assignee`, and never answers part of the roster:
 * a ferret whose projects do not fit one bounded read, or a task that cannot be read, is refused, not skipped.
 *
 * WHY one statement: the representative of a (ferret, project) pair and ITS ROW come back from the SAME statement, so they are
 * one snapshot. Picking the id in one statement and reading the row in the next let a reassignment commit between the two and
 * the live ferret disappear from the roster, and a roster that loses a ferret plans past its cap.
 *
 * WHY one revision: a roster of more than one statement (more ferrets than one probe names, or a read halved because it was
 * too large) is read between two looks at the board's change counter and answered only when it did not move, so a
 * reassignment between two batches can never lose a held slot.
 */
import type { Task } from '../../../contract/index.ts';
import { BoardUnavailableError, readAtOneRevision } from '../../lib/board/index.ts';
import { COLUMN_LIST } from './board-db-sql.ts';

/** Ferrets one statement names (one probe each). */
const HELD_CHUNK = 25;
/** Projects one ferret may hold Work in for the read to be whole; a ferret over it is refused, never cut short. */
const HELD_PROJECTS = 64;

/**
 * The representative Work row of each named ferret in each project it holds Work in (its lowest id): the ids from
 * `tasks_work_assignee`, grouped by project, a bounded probe per ferret (one more row than {@link HELD_PROJECTS}, so a ferret
 * over the bound is seen), and the rows by primary key in the same statement. `count` ferrets, one mark each.
 */
export const workHeldSql = (count: number): string =>
  `SELECT ${COLUMN_LIST}, version FROM tasks WHERE id IN (${Array.from(
    { length: count },
    () =>
      `SELECT id FROM (SELECT min(id) AS id FROM tasks WHERE assignee = ? AND stage IS NOT NULL GROUP BY project LIMIT ${HELD_PROJECTS + 1})`,
  ).join(' UNION ALL ')})`;

/** What the read needs of the store: one statement's rows for these ferrets, and the join of those rows into tasks. */
export interface WorkHeldPort<Row extends { readonly assignee: string | null }> {
  /** `'too-large'` when the statement's answer would not fit one read: the ferrets are then asked in two halves. */
  readonly rows: (sql: string, params: readonly string[]) => Promise<readonly Row[] | 'too-large'>;
  readonly join: (
    rows: readonly Row[],
  ) => Promise<{ readonly tasks: readonly Task[]; readonly unreadable: readonly { readonly id: string }[] }>;
  /** The board's change counter now: it moves with every card write. */
  readonly revision: () => Promise<number>;
}

/** The rows of these ferrets: ONE statement per ferret group, halved by ferret (never by project) when it is too large. */
async function rowsOf<Row extends { readonly assignee: string | null }>(
  chunk: readonly string[],
  port: WorkHeldPort<Row>,
): Promise<readonly Row[]> {
  const rows = await port.rows(workHeldSql(chunk.length), chunk);
  if (rows !== 'too-large') return rows;
  if (chunk.length === 1) throw new BoardUnavailableError(`what ferret ${chunk[0]} holds is too large to read`);
  const half = Math.ceil(chunk.length / 2);
  return [...(await rowsOf(chunk.slice(0, half), port)), ...(await rowsOf(chunk.slice(half), port))];
}

export async function workHeldBy<Row extends { readonly assignee: string | null }>(
  ferrets: readonly string[],
  port: WorkHeldPort<Row>,
): Promise<readonly Task[]> {
  const names = [...new Set(ferrets)];
  return await readAtOneRevision(port.revision, async () => await heldOf(names, port), 'the roster');
}

async function heldOf<Row extends { readonly assignee: string | null }>(
  names: readonly string[],
  port: WorkHeldPort<Row>,
): Promise<readonly Task[]> {
  const found: Task[] = [];
  for (let at = 0; at < names.length; at += HELD_CHUNK) {
    const chunk = names.slice(at, at + HELD_CHUNK);
    const rows = await rowsOf(chunk, port);
    for (const name of chunk)
      if (rows.filter(row => row.assignee === name).length > HELD_PROJECTS)
        throw new BoardUnavailableError(`ferret ${name} holds Work in more than ${HELD_PROJECTS} projects`);
    const { tasks, unreadable } = await port.join(rows);
    if (unreadable.length > 0)
      throw new BoardUnavailableError(
        `a task a live ferret holds could not be read: ${unreadable.map(each => each.id).join(', ')}`,
      );
    found.push(...tasks);
  }
  return found;
}
