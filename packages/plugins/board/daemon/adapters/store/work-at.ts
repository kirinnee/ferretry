/**
 * The Work tasks standing at given stages, read from the store (Work wiring W2 fix 1): the one statement the units read asks, so
 * the set it judges is "these stages" and never "the open tasks and whatever a wait names". It does not depend on the lane: a
 * `proven` task is stored in the closed lane, which the open scan leaves out.
 *
 * Archived and dropped tasks are not part of it. The scan walks `tasks_idk` (every unarchived task, in board order) and keeps the
 * rows of the stages, a page at a time, so it never reads the events of a task it does not return.
 */
import { COLUMN_LIST } from './board-db-sql.ts';

/** `count` stages, and the page of tasks after the id key `?` (the last placeholder). */
export const workAtSql = (count: number, limit: number): string =>
  `SELECT ${COLUMN_LIST}, version FROM tasks INDEXED BY tasks_idk WHERE archived_at IS NULL AND dropped = 0 AND stage IN (${Array.from({ length: count }, () => '?').join(', ')}) AND idk > ? ORDER BY idk LIMIT ${limit}`;
