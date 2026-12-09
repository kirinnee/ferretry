import { Database, type Statement } from 'bun:sqlite';
import { chmodSync, closeSync, openSync, readSync } from 'node:fs';

/**
 * THE RECEIPT STORE (CORE-6b): one sqlite file, WAL, `synchronous = NORMAL`, one statement per call on the hot path.
 *
 * A row is one (caller, route, request id) key and the fingerprint of the request that first used it. It is `in-flight`
 * from BEFORE the effect, `done` (with the answer, replayed verbatim) once the effect has an answer, `done-unkept` when the
 * effect SUCCEEDED but its answer is too big (or too secret) to keep (a replay says "done, read the reconcile route"), and
 * `unknown` when the effect may have happened and nobody can say how it ended (a restart left it `in-flight`, or the
 * handler threw past the typed refusals). A repeat of an `unknown` row, or of an `in-flight` one no call of this process is
 * running (the previous process died holding it), is `409 outcome_unknown`: it is NEVER run again.
 *
 * AGE ONLY. A row leaves the table when its own window ends, never to make room: past a bound a NEW id is refused
 * ({@link Begun} `full`), and an id already held is still answered. Three bounds, all stated here and in the PR:
 *
 * - rows: {@link DEFAULT_MAX_RECEIPTS} in all, and {@link CALLER_QUOTA_DIVISOR}th of that for any ONE caller, so a runaway
 *   caller is refused alone and never takes the owner's room;
 * - bytes: {@link DEFAULT_MAX_BYTES} of kept answers in all (the sum of the stored headers and bodies, loaded once when the
 *   file is opened), and a {@link CALLER_QUOTA_DIVISOR}th of that for any ONE caller. An answer that would pass either is
 *   kept as `done-unkept`. Bytes NEVER refuse a new id (only rows do), so a runaway caller loses its own replays' bodies and
 *   never the owner's room;
 * - file: `auto_vacuum = INCREMENTAL`, and each sweep returns up to {@link VACUUM_PAGES} freed pages to the disk, so the
 *   file follows the live rows down instead of staying at its high-water mark.
 *
 * The store is synchronous (`bun:sqlite`), so every call is bounded by an index on the key (or on `expires_ms` for the
 * sweep, which deletes at most {@link SWEEP_BATCH} rows). Rows are in a rowid table (the answers are ~100 KB, which a
 * WITHOUT ROWID table keeps inside its primary-key b-tree).
 *
 * NEVER DROPPED. A file this build cannot read is refused with a sentence ({@link ReceiptStoreRefused}); the rows it holds
 * may be the only record of an effect that is in flight, so nothing deletes them but the owner (the remedy is in the sentence).
 *
 * `synchronous = NORMAL` is a declared trade-off: on a POWER LOSS (not a process crash) the in-flight insert of the last
 * moments can be lost after its effect was made durable elsewhere, and a retry then runs again. A crash of the daemon
 * process alone loses nothing (the WAL is the OS's).
 */
const RECEIPT_SCHEMA_VERSION = 2;
/** The most rows kept: at this many live receipts a new id is refused rather than evicting a live one. */
const DEFAULT_MAX_RECEIPTS = 200_000;
/** One caller may hold a tenth of the row cap. */
const CALLER_QUOTA_DIVISOR = 10;
/** The most bytes of answers kept in all: 256 MiB. */
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
/** The most bytes of one answer kept for a replay; a bigger success is kept as `done-unkept` (the client reconciles). */
export const MAX_ANSWER_BYTES = 256 * 1024;
/** Expired rows one sweep removes, so a sweep is a bounded slice of the main thread. */
const SWEEP_BATCH = 500;
/** Freed pages one sweep hands back to the disk. */
const VACUUM_PAGES = 256;

/** Where the file is, for every sentence that names it (relative to the state home). */
export const RECEIPT_FILE_NAME = 'state/kernel/receipts.sqlite';

/** What to do about a store that cannot be used: one remedy, said the same way by the 503, the doctor and `fyd --check`. */
export const RECEIPT_REMEDY =
  `Stop the daemon, move ${RECEIPT_FILE_NAME} (and its -wal and -shm) aside, and start it again. ` +
  `Requests that were in flight then are unknown: read the board to see what they did.`;

type ReceiptState = 'in-flight' | 'done' | 'done-unkept' | 'unknown';

/** What a replay answers: the stored status, headers and body of the first answer. */
export interface StoredAnswer {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: string;
}

export type Begun =
  /** The key is new (or its old receipt had expired): the caller owns it and must finalise, mark unknown, or release. */
  | { readonly kind: 'new' }
  /** The key holds this very request, answered. */
  | { readonly kind: 'done'; readonly answer: StoredAnswer }
  /** The key holds this request, which SUCCEEDED; its answer was not kept (too big): the client reads the reconcile route. */
  | { readonly kind: 'done-unkept'; readonly status: number }
  /** The key holds this request, and its effect is running in this process. */
  | { readonly kind: 'in-flight' }
  /** The key holds this request, and nobody can say how it ended. */
  | { readonly kind: 'unknown' }
  /** The key holds ANOTHER request: the same id was used for a different body, path or query. */
  | { readonly kind: 'mismatch' }
  /** A bound is reached and this id is new: nothing ran. `caller` = this caller's own quota; `store` = the whole store. */
  | { readonly kind: 'full'; readonly scope: 'caller' | 'store' };

interface Row {
  readonly fingerprint: string;
  readonly state: ReceiptState;
  readonly status: number | null;
  readonly bytes: number;
  readonly expires_ms: number;
  readonly headers: string | null;
  readonly body: string | null;
}

/** The file could not be used as it is, and this sentence says why and what to do. Never thrown for a transient fault. */
export class ReceiptStoreRefused extends Error {
  constructor(readonly sentence: string) {
    super(sentence);
    this.name = 'ReceiptStoreRefused';
  }
}

/**
 * The file lives in `state/kernel/`, which the home makes 0700 before anything is opened. This store makes no folder; it
 * creates the FILE 0600 before opening it, and the `-wal` and `-shm` beside it are put to 0600 once open.
 */
export interface ReceiptStoreOptions {
  readonly path: string;
  readonly maxReceipts?: number;
  readonly maxBytes?: number;
  /** Rows one caller may hold; default a tenth of `maxReceipts`. */
  readonly callerQuota?: number;
}

const SQLITE_MAGIC = 'SQLite format 3\0';

/** The header of a sqlite file: its schema version (`user_version`, offset 60) — read as bytes, so nothing is opened or created. */
function readHeaderVersion(path: string): { readonly ok: true; readonly version: number } | { readonly ok: false } {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const header = Buffer.alloc(100);
    const read = readSync(fd, header, 0, 100, 0);
    if (read === 0) return { ok: true, version: 0 };
    if (read < 100 || header.toString('latin1', 0, 16) !== SQLITE_MAGIC) return { ok: false };
    return { ok: true, version: header.readUInt32BE(60) };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { ok: true, version: 0 } : { ok: false };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * What `fyd --check` and the doctor say about the file without opening it: `undefined` when it is absent, empty or of this
 * build's format, else the sentence. A version recorded only in the `-wal` reads as 0 (fine: the open itself decides).
 */
export function receiptFileProblem(path: string): string | undefined {
  const header = readHeaderVersion(path);
  if (!header.ok)
    return `${RECEIPT_FILE_NAME} is not a readable receipt file, so no mutating request can be kept exactly once. ${RECEIPT_REMEDY}`;
  if (header.version !== 0 && header.version !== RECEIPT_SCHEMA_VERSION)
    return `${RECEIPT_FILE_NAME} is of format ${header.version}, and this daemon reads format ${RECEIPT_SCHEMA_VERSION}, so no mutating request can be kept exactly once. ${RECEIPT_REMEDY}`;
  return undefined;
}

export class ReceiptStore {
  readonly #database: Database;
  readonly #max: number;
  readonly #maxBytes: number;
  readonly #quota: number;
  readonly #insert: Statement;
  readonly #select: Statement;
  readonly #replace: Statement;
  readonly #caller: Statement;
  readonly #finalise: Statement;
  readonly #unkept: Statement;
  readonly #unknown: Statement;
  readonly #release: Statement;
  readonly #sweep: Statement;
  #live = 0;
  #bytes = 0;
  /** Rows held per caller (in-flight and answered, expired ones until swept). */
  readonly #perCaller = new Map<string, number>();
  /** Bytes of kept answers per caller (expired ones until swept). */
  readonly #callerBytes = new Map<string, number>();

  constructor(options: ReceiptStoreOptions) {
    this.#max = options.maxReceipts ?? DEFAULT_MAX_RECEIPTS;
    this.#maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.#quota = options.callerQuota ?? Math.max(1, Math.floor(this.#max / CALLER_QUOTA_DIVISOR));
    const onDisk = options.path !== ':memory:';
    if (onDisk) {
      const problem = receiptFileProblem(options.path);
      if (problem !== undefined) throw new ReceiptStoreRefused(problem);
      // 0600 before sqlite opens it (it would take the umask), and the siblings follow once they exist.
      closeSync(openSync(options.path, 'a', 0o600));
    }
    this.#database = new Database(options.path, { create: true, strict: true });
    try {
      // `auto_vacuum` only takes on a file with no table yet, so it comes first; an existing file keeps its own.
      this.#database.exec('PRAGMA auto_vacuum = INCREMENTAL');
      this.#database.exec('PRAGMA journal_mode = WAL');
      this.#database.exec('PRAGMA synchronous = NORMAL');
      this.#database.exec('PRAGMA busy_timeout = 5000');
      const version = (this.#database.query('PRAGMA user_version').get() as { user_version: number }).user_version;
      const tables = (
        this.#database.query("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number }
      ).n;
      if (version === 0 && tables === 0) {
        this.#database.exec(
          `CREATE TABLE receipts (
             id INTEGER PRIMARY KEY,
             key TEXT NOT NULL UNIQUE,
             caller TEXT NOT NULL,
             fingerprint TEXT NOT NULL,
             state TEXT NOT NULL,
             status INTEGER,
             bytes INTEGER NOT NULL DEFAULT 0,
             expires_ms INTEGER NOT NULL,
             headers TEXT,
             body TEXT
           )`,
        );
        this.#database.exec('CREATE INDEX receipts_expiry ON receipts (expires_ms)');
        this.#database.exec(`PRAGMA user_version = ${RECEIPT_SCHEMA_VERSION}`);
      } else if (version !== RECEIPT_SCHEMA_VERSION) {
        throw new ReceiptStoreRefused(
          `${RECEIPT_FILE_NAME} is of format ${version}, and this daemon reads format ${RECEIPT_SCHEMA_VERSION}, so no mutating request can be kept exactly once. ${RECEIPT_REMEDY}`,
        );
      }
      for (const suffix of onDisk ? ['-wal', '-shm'] : []) {
        try {
          chmodSync(`${options.path}${suffix}`, 0o600);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      this.#insert = this.#database.query(
        "INSERT INTO receipts (key, caller, fingerprint, state, expires_ms) VALUES (?, ?, ?, 'in-flight', ?) ON CONFLICT (key) DO NOTHING",
      );
      this.#select = this.#database.query(
        'SELECT fingerprint, state, status, bytes, expires_ms, headers, body FROM receipts WHERE key = ? LIMIT 1',
      );
      this.#replace = this.#database.query(
        "UPDATE receipts SET fingerprint = ?, state = 'in-flight', status = NULL, bytes = 0, headers = NULL, body = NULL, expires_ms = ? WHERE key = ? AND expires_ms <= ?",
      );
      this.#caller = this.#database.query('SELECT caller FROM receipts WHERE key = ? LIMIT 1');
      this.#finalise = this.#database.query(
        "UPDATE receipts SET state = 'done', status = ?, bytes = ?, headers = ?, body = ? WHERE key = ?",
      );
      this.#unkept = this.#database.query("UPDATE receipts SET state = 'done-unkept', status = ? WHERE key = ?");
      this.#unknown = this.#database.query("UPDATE receipts SET state = 'unknown' WHERE key = ?");
      this.#release = this.#database.query('DELETE FROM receipts WHERE key = ? RETURNING caller');
      this.#sweep = this.#database.query(
        'DELETE FROM receipts WHERE id IN (SELECT id FROM receipts WHERE expires_ms <= ? LIMIT ?) RETURNING caller, bytes',
      );
      const held = this.#database
        .query('SELECT caller, count(*) AS n, sum(bytes) AS bytes FROM receipts GROUP BY caller')
        .all() as { caller: string; n: number; bytes: number }[];
      for (const row of held) {
        this.#perCaller.set(row.caller, row.n);
        if (row.bytes > 0) this.#callerBytes.set(row.caller, row.bytes);
        this.#live += row.n;
        this.#bytes += row.bytes;
      }
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  /** Live receipts held (expired ones are counted until a sweep removes them). */
  get size(): number {
    return this.#live;
  }

  /** Bytes of kept answers (headers and bodies), expired ones counted until a sweep removes them. */
  get bytes(): number {
    return this.#bytes;
  }

  #grow(caller: string): void {
    this.#live += 1;
    this.#perCaller.set(caller, (this.#perCaller.get(caller) ?? 0) + 1);
  }

  #shrink(caller: string, bytes: number): void {
    this.#live -= 1;
    this.#unbyte(caller, bytes);
    const left = (this.#perCaller.get(caller) ?? 1) - 1;
    if (left <= 0) this.#perCaller.delete(caller);
    else this.#perCaller.set(caller, left);
  }

  #unbyte(caller: string, bytes: number): void {
    if (bytes === 0) return;
    this.#bytes -= bytes;
    const left = (this.#callerBytes.get(caller) ?? 0) - bytes;
    if (left <= 0) this.#callerBytes.delete(caller);
    else this.#callerBytes.set(caller, left);
  }

  /**
   * Writes the `in-flight` receipt BEFORE the effect, or says what the key already holds. The hot path (a new key) is
   * one `INSERT`; a repeat costs one more `SELECT`.
   */
  begin(key: string, caller: string, fingerprint: string, nowMs: number, windowMs: number): Begun {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const full = this.#fullFor(caller);
      if (full === undefined && this.#insert.run(key, caller, fingerprint, nowMs + windowMs).changes === 1) {
        this.#grow(caller);
        return { kind: 'new' };
      }
      const held = this.#select.get(key) as Row | null;
      if (held === null) {
        // A bound is reached: age is the only way out, so one bounded sweep, then the answer.
        if (this.sweep(nowMs) > 0 && this.#fullFor(caller) === undefined) continue;
        return { kind: 'full', scope: this.#fullFor(caller) ?? 'store' };
      }
      if (held.expires_ms <= nowMs) {
        if (this.#replace.run(fingerprint, nowMs + windowMs, key, nowMs).changes === 1) {
          this.#unbyte(caller, held.bytes);
          return { kind: 'new' };
        }
        continue;
      }
      if (held.fingerprint !== fingerprint) return { kind: 'mismatch' };
      switch (held.state) {
        case 'in-flight':
          return { kind: 'in-flight' };
        case 'done-unkept':
          return { kind: 'done-unkept', status: held.status ?? 200 };
        case 'done':
          if (held.status === null || held.body === null) return { kind: 'unknown' };
          return {
            kind: 'done',
            answer: {
              status: held.status,
              headers: JSON.parse(held.headers ?? '[]') as [string, string][],
              body: held.body,
            },
          };
        default:
          return { kind: 'unknown' };
      }
    }
    return { kind: 'unknown' };
  }

  /** Which ROW bound a NEW id from this caller would pass, if any (bytes never refuse an id: `finalise` keeps or drops the body). */
  #fullFor(caller: string): 'caller' | 'store' | undefined {
    if (this.#live >= this.#max) return 'store';
    if ((this.#perCaller.get(caller) ?? 0) >= this.#quota) return 'caller';
    return undefined;
  }

  /**
   * The effect has an answer worth replaying. Returns `kept: false` when keeping it would pass the byte budget, or this
   * caller's tenth of it: the receipt is then `done-unkept` (the effect still succeeded; a repeat says so and names the
   * reconcile route).
   */
  finalise(key: string, answer: StoredAnswer): { readonly kept: boolean } {
    const headers = JSON.stringify(answer.headers);
    const bytes = Buffer.byteLength(headers) + Buffer.byteLength(answer.body);
    const owner = (this.#caller.get(key) as { caller: string } | null)?.caller;
    const mine = owner === undefined ? 0 : (this.#callerBytes.get(owner) ?? 0);
    if (
      owner === undefined ||
      this.#bytes + bytes > this.#maxBytes ||
      mine + bytes > this.#maxBytes / CALLER_QUOTA_DIVISOR
    ) {
      this.#unkept.run(answer.status, key);
      return { kept: false };
    }
    if (this.#finalise.run(answer.status, bytes, headers, answer.body, key).changes === 1) {
      this.#bytes += bytes;
      this.#callerBytes.set(owner, mine + bytes);
    }
    return { kept: true };
  }

  /** The effect SUCCEEDED and its answer is not kept: a repeat is "done" and the client reads the reconcile route. */
  markUnkept(key: string, status: number): void {
    this.#unkept.run(status, key);
  }

  /** The effect may have happened and nothing can say what it answered: a repeat is `409 outcome_unknown`. */
  markUnknown(key: string): void {
    this.#unknown.run(key);
  }

  /** The request certainly did nothing (`noEffect`): the receipt goes, so the same id may be sent again. */
  release(key: string): void {
    const gone = this.#release.get(key) as { caller: string } | null;
    if (gone !== null) this.#shrink(gone.caller, 0);
  }

  /**
   * Removes up to {@link SWEEP_BATCH} receipts whose window has ended (never a live one) and hands up to
   * {@link VACUUM_PAGES} freed pages back to the disk.
   */
  sweep(nowMs: number): number {
    const gone = this.#sweep.all(nowMs, SWEEP_BATCH) as { caller: string; bytes: number }[];
    for (const row of gone) this.#shrink(row.caller, row.bytes);
    // Whatever the file has free (this sweep's or an earlier one's) goes back to the disk, a bounded slice at a time.
    const free = (this.#database.query('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count;
    if (free > 0) this.#database.exec(`PRAGMA incremental_vacuum(${VACUUM_PAGES})`);
    return gone.length;
  }

  close(): void {
    this.#database.close();
  }
}
