/**
 * A write that decides from more than its own row (Work wiring E5): the versions of the rows its decision read, and a commit
 * that holds only while every one of them is still as it was read.
 *
 * WHY a version check inside the commit and not a re-read before it: any read that stands between the check and the write
 * leaves a window another commit can land in, and some writes (a deadline's `failed`) cannot be taken back. The versions are
 * tested by the same transaction that stores the write: a row that moved changes no row count, the mutation fails as stale,
 * and nothing is written. WHY only versions: the rows' bodies were read once, with these versions, by the read the decision
 * stands on; a write reads none of them again, so the number of dependencies a task may have never decides whether it fits.
 */
const marks = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

/** The id and version of each named row: two small columns, never a body. */
export const versionsSql = (count: number): string => `SELECT id, version FROM tasks WHERE id IN (${marks(count)})`;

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
