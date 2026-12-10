/**
 * The lineage table. APPEND-ONLY (kernel/worker-db): add a table or index by appending its CREATE; never edit or
 * reorder a statement, an edit is `damaged`. `parent`, `mode` and `ended_at` are NULL when absent.
 */
export const LINEAGE_SCHEMA: readonly string[] = [
  `CREATE TABLE lineage (
     id TEXT PRIMARY KEY, parent TEXT, mode TEXT, state TEXT NOT NULL,
     created_at INTEGER NOT NULL, ended_at INTEGER, archived INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID`,
  // The archive pass: "autonomous, stopped, not archived, ended by T, oldest first" is one index range, never a walk.
  'CREATE INDEX lineage_due ON lineage (archived, mode, state, ended_at, id)',
];
