/**
 * A write that rests on a picture of the whole board (Work wiring E5): the board's ONE change counter as the decision read it,
 * and a commit that holds only while the board is still at that counter.
 *
 * WHY one counter and not a version per fact: every board commit bumps it (the `changes` sequence the worker writes inside
 * each mutation), so a single predicate, tested by the same transaction that stores the write, covers every row the decision
 * could have read. A commit that landed in between changes no row count here: the statement misses, the mutation fails as
 * stale, and nothing is written. Nothing outside the board's rows (the live ferrets, a lane file) is covered, and none needs to
 * be: a write guarded this way is one a later pass can take back.
 */

/** The board's change counter as the worker keeps it: the highest `changes` sequence so far (0 before any commit). */
const COUNTER_SQL = "COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'changes'), 0)";

/** The guard statement for a write of row `id`: it matches only while the counter is still `revision`, and a miss is the write's failure. */
export const revisionGuard = (id: string, revision: number) => ({
  sql: `UPDATE tasks SET version = version WHERE id = ? AND ${COUNTER_SQL} = ?`,
  params: [id, revision],
  expectChanges: 1,
});
