/**
 * The Tail log's tables (FT-6): ONE table of records and ONE small table of heads, in the Ferrets worker database.
 * APPENDED to `LINEAGE_SCHEMA` (kernel/worker-db: append-only, never edit or reorder a statement); a file that already
 * exists builds them after open, one statement per transaction (CORE-78), so a big file never holds the daemon's open.
 *
 * - `tail_log`: one row per record. `g` is the global order the sweep and "newest row" use; `(ferret, epoch, v)` is the
 *   version a reader asks by (`v` is `TailVersion.seq`), and the unique index over it IS the read path. `record_id` is
 *   unique per ferret, so a record that arrives twice is stored once. `body` is the record's UTF-8 JSON text (a blob
 *   column, read back with `CAST(body AS TEXT)`: the worker answers JSON, and a blob would travel as a list of numbers).
 *   `src_offset` is where in the source this record ENDS: the only place a restarted reader learns where to resume (S1:
 *   the one strategy with 0 lost and 0 duplicated). `size` is the body's byte length, kept so retention never reads a body.
 * - `tail_view`: the head per ferret: the version of the newest record, the registers and the translator cursors as
 *   JSON text, and `bytes`, the body bytes the ferret holds (the retention check is one row read, never a scan).
 *
 * The receipt of a batch is the store's own `requests` row, written in the same transaction (see writer.ts).
 */
export const TAIL_LOG_SCHEMA: readonly string[] = [
  `CREATE TABLE tail_log (
     g INTEGER PRIMARY KEY, ferret TEXT NOT NULL, epoch INTEGER NOT NULL, v INTEGER NOT NULL, record_id TEXT NOT NULL,
     kind TEXT NOT NULL, body BLOB NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL, src_offset INTEGER NOT NULL,
     UNIQUE (ferret, epoch, v), UNIQUE (ferret, record_id))`,
  // "The oldest rows of one ferret" and "its newest row": the sweep and the resume point.
  'CREATE INDEX tail_log_ferret_g ON tail_log (ferret, g)',
  `CREATE TABLE tail_view (
     ferret TEXT PRIMARY KEY, epoch INTEGER NOT NULL, v INTEGER NOT NULL, registers TEXT NOT NULL, cursors TEXT NOT NULL,
     bytes INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID`,
];

/** Where a read of one page of one ferret's records goes: `(ferret, epoch, v > n) LIMIT 50`, by the unique index. */
export const PAGE_RECORDS = 50;
/** The body one record may carry: a page of 50 may be refused by the worker's 256 KiB answer cap, but one record never is. */
export const MAX_BODY_BYTES = 128 * 1024;
/** What one ferret keeps (N3): past it the oldest rows go. */
export const RETAIN_BYTES = 256 * 1024 * 1024;
