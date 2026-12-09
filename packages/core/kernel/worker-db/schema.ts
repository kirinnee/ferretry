/**
 * The tables every worker database gets, beside the plugin's own. `schema: 1`: they are built only in a file that holds
 * no table, together with a hash of the whole schema (standard + plugin) in `meta`. A plugin schema is append-only: add
 * a table or index by appending its CREATE; never edit or reorder a statement. A file built from a prefix of the list
 * gets only the appended tail on open; any other hash is `damaged`, and a file of another format is refused by the
 * kernel. There is no migration.
 */
export const STANDARD_SCHEMA: readonly string[] = [
  // Exactly once: replay of the same caller + id + digest answers the stored result and the version it carried.
  `CREATE TABLE requests (
     caller TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL,
     version INTEGER NOT NULL, at INTEGER NOT NULL,
     PRIMARY KEY (caller, request_id)) WITHOUT ROWID`,
  'CREATE INDEX requests_at ON requests (at)',
  // Side effects written in the same transaction as the change. `lease_until` is the next time it may be claimed (a lease
  // or a retry time); `attempts` counts tries and is the lease token; `state` is 'pending' or 'dead' (out of tries).
  `CREATE TABLE outbox (
     effect_id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
     state TEXT NOT NULL DEFAULT 'pending', lease_until INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0)`,
  'CREATE INDEX outbox_due ON outbox (state, lease_until)',
  // Deltas: AUTOINCREMENT so a swept version number is never reused.
  `CREATE TABLE changes (
     version INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, id TEXT NOT NULL,
     tombstone INTEGER NOT NULL, at INTEGER NOT NULL)`,
  'CREATE INDEX changes_at ON changes (at)',
  // `changes_floor`: the newest version a sweep removed (a number); `schema_hash`: the schema this file was built from.
  'CREATE TABLE meta (key TEXT PRIMARY KEY, value NOT NULL) WITHOUT ROWID',
];
