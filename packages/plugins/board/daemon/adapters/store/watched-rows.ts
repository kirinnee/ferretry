/**
 * A write that decides from more than its own row (Work wiring E5): the task and the rows its decision READ, in one snapshot,
 * and a commit that holds only while every one of them is still as it was read.
 *
 * WHY a version check inside the commit and not a re-read before it: any read that stands between the check and the write
 * leaves a window another commit can land in, and some writes (a deadline's `failed`) cannot be taken back. The versions come
 * from the SAME statement as the rows, travel with the write, and are tested by the same transaction that stores it: a row that
 * moved changes no row count, the mutation fails as stale, and nothing is written.
 */
import { COLUMN_LIST } from './board-db-sql.ts';

const marks = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

/**
 * The task and the rows it names, by primary key, in ONE statement. The spec text is read for the task alone (the two
 * leading marks), as a point read carries it and a page never does.
 */
export const watchedSql = (count: number): string =>
  `SELECT ${COLUMN_LIST}, version, (SELECT version FROM work_specs WHERE task_id = tasks.id AND tasks.id = ?) AS spec_version, (SELECT markdown FROM work_specs WHERE task_id = tasks.id AND tasks.id = ?) AS spec_markdown FROM tasks WHERE id IN (${marks(count)})`;

/** The statement's parameters: the task named twice for the spec text, then every id. */
export const watchedParams = (id: string, named: readonly string[]): readonly string[] => [id, id, id, ...named];

/** A row as it was read: its id and the version it had. */
export interface Versioned {
  readonly id: string;
  readonly version: number;
}

/** One guard per row read: it matches only while the row still has that version, and `expectChanges` makes a miss the write's failure. */
export const guardStatements = (rows: readonly Versioned[]) =>
  rows.map(row => ({
    sql: 'UPDATE tasks SET version = version WHERE id = ? AND version = ?',
    params: [row.id, row.version],
    expectChanges: 1,
  }));
