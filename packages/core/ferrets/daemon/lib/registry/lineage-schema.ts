import { TAIL_LOG_SCHEMA } from '../tail-log/schema.ts';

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
  // CORE-20b: what an archived ferret keeps besides its flag (the old archive.json): when it left, the name it answered to,
  // the configuration times its callsign hold is measured from, and the journal position it ended on. One row per ARCHIVED,
  // not purged ferret; written in the SAME transaction as the flag and gone with it (a revive or a purge deletes it).
  `CREATE TABLE archive_info (
     id TEXT PRIMARY KEY, archived_at INTEGER NOT NULL, name TEXT, config_created_at TEXT, config_updated_at TEXT,
     last_sequence INTEGER NOT NULL, updated_at TEXT) WITHOUT ROWID`,
  // FT-6: the Tail log's tables, appended (a file made before them builds them after open, CORE-78).
  ...TAIL_LOG_SCHEMA,
];
