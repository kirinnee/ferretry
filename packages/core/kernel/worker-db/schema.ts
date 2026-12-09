/**
 * The tables every worker database gets, beside the plugin's own. `schema: 1`: they are built only in a file that holds
 * no table, and a file of another format is refused by the kernel when it is opened. There is no migration.
 */
export const STANDARD_SCHEMA: readonly string[] = [
  // Exactly once: replay of the same caller + id + digest answers the stored result.
  `CREATE TABLE requests (
     caller TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL,
     PRIMARY KEY (caller, request_id)) WITHOUT ROWID`,
  'CREATE INDEX requests_at ON requests (at)',
  // Side effects written in the same transaction as the change; `lease_until` keeps one attempt in flight.
  `CREATE TABLE outbox (
     effect_id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
     lease_until INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0)`,
  'CREATE INDEX outbox_lease ON outbox (lease_until)',
  // Deltas: AUTOINCREMENT so a swept version number is never reused.
  `CREATE TABLE changes (
     version INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, id TEXT NOT NULL,
     tombstone INTEGER NOT NULL, at INTEGER NOT NULL)`,
  'CREATE INDEX changes_at ON changes (at)',
  // `changes_floor`: the newest version a sweep removed.
  'CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL) WITHOUT ROWID',
];
