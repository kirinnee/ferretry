/**
 * The Tail log's tables (FT-6): records, heads and unfinished insertion ownership. They belong to the Tail host's OWN
 * state file (FT-7a/7b declares it and serves it with `serveWorkerDb(TAIL_LOG_SCHEMA)`), NEVER to the daemon's lineage
 * file: worker-db schemas are append-only (a statement taken out of a list is a `damaged` file) and the Tail host is a
 * separate process, possibly on another machine, with no lineage file to share. The list is therefore standalone; tests
 * build a database from `[...STANDARD_SCHEMA, ...TAIL_LOG_SCHEMA]`.
 *
 * - `tail_log`: one row per record. `g` orders rows WITHIN one ferret (the sweep and "newest row" use it). It has no
 *   AUTOINCREMENT, so a purge of the highest rows frees their `g`: it is never a global cursor. `(ferret, epoch, v)` is the
 *   version a reader asks by (`v` is `TailVersion.seq`), and the unique index over it IS the read path. `record_id` is
 *   unique per ferret, so a record that arrives twice is stored once. `body` is the record's UTF-8 JSON text (a blob
 *   column, read back with `CAST(body AS TEXT)`: the worker answers JSON, and a blob would travel as a list of numbers).
 *   `src_offset` is where in the source this record ENDS: the only place a restarted reader learns where to resume (S1:
 *   the one strategy with 0 lost and 0 duplicated). `size` is the body's byte length, kept so retention never reads a body.
 * - `tail_view`: the head per ferret: the version of the newest record, the registers and the translator cursors as
 *   JSON text, and `bytes`, the body bytes the ferret holds (the retention check is one row read, never a scan).
 * - `tail_pending`: records not yet acknowledged by a checkpoint, with the inserting receipt for diagnostics. Any
 *   later batch can recover a marked record's original proof. A checkpoint removes its mark only when it acknowledges
 *   that proof (or the row has none); deleting a log row removes its mark too. Completed rows need
 *   no history of notified ids: absence of a mark makes them duplicates even after every runtime cache is evicted.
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
  'ALTER TABLE tail_view ADD COLUMN format INTEGER NOT NULL DEFAULT 1',
  // Where a row's own LINE sits in the transcript it came from: the file's identity ('' = no proof) and the byte the line STARTS
  // at. Offsets repeat in every file of one ferret, so a place is found by (ferret, identity, start), never by an offset alone.
  // `src_offset` above is where the whole BATCH ended (the resume point), which is not a line's place.
  "ALTER TABLE tail_log ADD COLUMN src_identity TEXT NOT NULL DEFAULT ''",
  'ALTER TABLE tail_log ADD COLUMN src_start INTEGER NOT NULL DEFAULT 0',
  'CREATE INDEX tail_log_place ON tail_log (ferret, src_identity, src_start)',
  // Only unfinished insertions: a checkpoint removes them, and retention/format repair removes their row with them.
  `CREATE TABLE tail_pending (
     ferret TEXT NOT NULL, record_id TEXT NOT NULL, batch TEXT NOT NULL,
     PRIMARY KEY (ferret, record_id)) WITHOUT ROWID`,
  `CREATE TRIGGER tail_pending_delete AFTER DELETE ON tail_log BEGIN
     DELETE FROM tail_pending WHERE ferret = OLD.ferret AND record_id = OLD.record_id;
   END`,
];

/** Earlier logs can hold missing or misordered rows, or rows without the row contract's fields (a place, pictures, notes), and must be replayed into a fresh epoch: no row of an older format is read. */
export const TAIL_LOG_FORMAT = 4;

/** Where a read of one page of one ferret's records goes: `(ferret, epoch, v > n) LIMIT 50`, by the unique index. */
export const PAGE_RECORDS = 50;
/** The body one record may carry: a page of 50 may be refused by the worker's 256 KiB answer cap, but one record never is. */
export const MAX_BODY_BYTES = 128 * 1024;
/** The writer and runtime weigh the final serialized row in exactly the same units. */
export const bodyBytes = (body: string): number => Buffer.byteLength(body, 'utf8');
/** What one ferret keeps (N3): past it the oldest rows go. */
export const RETAIN_BYTES = 256 * 1024 * 1024;
