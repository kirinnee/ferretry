import { Database, type Statement } from 'bun:sqlite';

/**
 * THE RECEIPT STORE (CORE-6b): one sqlite file, WAL, `synchronous = NORMAL`, one statement per call on the hot path.
 *
 * A row is one (caller, route, request id) key and the fingerprint of the request that first used it. It is `in-flight`
 * from BEFORE the effect, `done` (with the answer, replayed verbatim) once the effect has an answer, and `unknown` when
 * the effect may have happened but nobody can say what it answered (a restart left it `in-flight`, the handler threw
 * past the typed refusals, or the answer was too big or too secret to keep). A repeat of an `unknown` row, or of an `in-flight` one no call of this process is running (the
 * previous process died holding it), is `409 outcome_unknown`: it is NEVER run again.
 *
 * AGE ONLY. A row leaves the table when its own window ends, never to make room: at the size cap a NEW id is refused
 * ({@link Begun} `full`), and an id already held is still answered. The window is per route, so a row carries its own end.
 *
 * The store is synchronous (`bun:sqlite`), so every call is bounded by an index on the primary key (or on
 * `expires_ms` for the sweep, which deletes at most {@link SWEEP_BATCH} rows).
 */
const RECEIPT_SCHEMA_VERSION = 1;
/** The most rows kept: at this many live receipts a new id is refused rather than evicting a live one. */
const DEFAULT_MAX_RECEIPTS = 200_000;
/** The most bytes of one answer kept for a replay; a bigger answer is kept as `unknown` (the client reconciles). */
export const MAX_ANSWER_BYTES = 256 * 1024;
/** Expired rows one sweep removes, so a sweep is a bounded slice of the main thread. */
const SWEEP_BATCH = 500;

type ReceiptState = 'in-flight' | 'done' | 'unknown';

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
  /** The key holds this request, and its effect is running in this process. */
  | { readonly kind: 'in-flight' }
  /** The key holds this request, and nobody can say how it ended. */
  | { readonly kind: 'unknown' }
  /** The key holds ANOTHER request: the same id was used for a different body, path or query. */
  | { readonly kind: 'mismatch' }
  /** The store holds as many live receipts as it may and this id is new: nothing ran. */
  | { readonly kind: 'full' };

interface Row {
  readonly fingerprint: string;
  readonly state: ReceiptState;
  readonly status: number | null;
  readonly headers: string | null;
  readonly body: string | null;
  readonly expires_ms: number;
}

/**
 * The file lives in `state/kernel/`, which the home makes 0700 before anything is opened, so no other user reaches it (the
 * answers it keeps are the ones the caller was given); this store makes no folder and sets no mode itself.
 */
export interface ReceiptStoreOptions {
  readonly path: string;
  readonly maxReceipts?: number;
}

export class ReceiptStore {
  readonly #database: Database;
  readonly #max: number;
  readonly #insert: Statement;
  readonly #select: Statement;
  readonly #replace: Statement;
  readonly #finalise: Statement;
  readonly #unknown: Statement;
  readonly #release: Statement;
  readonly #sweep: Statement;
  readonly #count: Statement;
  #live: number;

  constructor(options: ReceiptStoreOptions) {
    this.#max = options.maxReceipts ?? DEFAULT_MAX_RECEIPTS;
    this.#database = new Database(options.path, { create: true, strict: true });
    this.#database.exec('PRAGMA journal_mode = WAL');
    this.#database.exec('PRAGMA synchronous = NORMAL');
    this.#database.exec('PRAGMA busy_timeout = 5000');
    const version = (this.#database.query('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version !== RECEIPT_SCHEMA_VERSION) {
      // Receipts are a rolling window of recent requests, not a history: a file of another format is dropped, never read.
      this.#database.exec('DROP TABLE IF EXISTS receipts');
      this.#database.exec(`PRAGMA user_version = ${RECEIPT_SCHEMA_VERSION}`);
    }
    this.#database.exec(
      `CREATE TABLE IF NOT EXISTS receipts (
         key TEXT PRIMARY KEY,
         fingerprint TEXT NOT NULL,
         state TEXT NOT NULL,
         status INTEGER,
         headers TEXT,
         body TEXT,
         expires_ms INTEGER NOT NULL
       ) WITHOUT ROWID`,
    );
    this.#database.exec('CREATE INDEX IF NOT EXISTS receipts_expiry ON receipts (expires_ms)');
    this.#insert = this.#database.query(
      "INSERT INTO receipts (key, fingerprint, state, expires_ms) VALUES (?, ?, 'in-flight', ?) ON CONFLICT (key) DO NOTHING",
    );
    this.#select = this.#database.query(
      'SELECT fingerprint, state, status, headers, body, expires_ms FROM receipts WHERE key = ? LIMIT 1',
    );
    this.#replace = this.#database.query(
      "UPDATE receipts SET fingerprint = ?, state = 'in-flight', status = NULL, headers = NULL, body = NULL, expires_ms = ? WHERE key = ? AND expires_ms <= ?",
    );
    this.#finalise = this.#database.query(
      "UPDATE receipts SET state = 'done', status = ?, headers = ?, body = ? WHERE key = ?",
    );
    this.#unknown = this.#database.query("UPDATE receipts SET state = 'unknown' WHERE key = ?");
    this.#release = this.#database.query('DELETE FROM receipts WHERE key = ?');
    this.#sweep = this.#database.query(
      'DELETE FROM receipts WHERE key IN (SELECT key FROM receipts WHERE expires_ms <= ? LIMIT ?)',
    );
    this.#count = this.#database.query('SELECT count(*) AS n FROM receipts');
    this.#live = (this.#count.get() as { n: number }).n;
  }

  /** Live receipts held (expired ones are counted until a sweep removes them). */
  get size(): number {
    return this.#live;
  }

  /**
   * Writes the `in-flight` receipt BEFORE the effect, or says what the key already holds. The hot path (a new key) is
   * one `INSERT`; a repeat costs one more `SELECT`.
   */
  begin(key: string, fingerprint: string, nowMs: number, windowMs: number): Begun {
    if (this.#live < this.#max) {
      if (this.#insert.run(key, fingerprint, nowMs + windowMs).changes === 1) {
        this.#live += 1;
        return { kind: 'new' };
      }
    }
    const held = this.#select.get(key) as Row | null;
    if (held === null) {
      // At the cap: age is the only way out, so one bounded sweep, then the answer.
      this.sweep(nowMs);
      if (this.#live >= this.#max) return { kind: 'full' };
      return this.begin(key, fingerprint, nowMs, windowMs);
    }
    if (held.expires_ms <= nowMs) {
      return this.#replace.run(fingerprint, nowMs + windowMs, key, nowMs).changes === 1
        ? { kind: 'new' }
        : this.begin(key, fingerprint, nowMs, windowMs);
    }
    if (held.fingerprint !== fingerprint) return { kind: 'mismatch' };
    if (held.state === 'in-flight') return { kind: 'in-flight' };
    if (held.state === 'unknown' || held.status === null || held.body === null) return { kind: 'unknown' };
    return {
      kind: 'done',
      answer: {
        status: held.status,
        headers: JSON.parse(held.headers ?? '[]') as [string, string][],
        body: held.body,
      },
    };
  }

  /** The effect has an answer worth replaying. */
  finalise(key: string, answer: StoredAnswer): void {
    this.#finalise.run(answer.status, JSON.stringify(answer.headers), answer.body, key);
  }

  /** The effect may have happened and nothing can say what it answered: a repeat is `409 outcome_unknown`. */
  markUnknown(key: string): void {
    this.#unknown.run(key);
  }

  /** The request certainly did nothing (`noEffect`): the receipt goes, so the same id may be sent again. */
  release(key: string): void {
    if (this.#release.run(key).changes === 1) this.#live -= 1;
  }

  /** Removes up to {@link SWEEP_BATCH} receipts whose window has ended. Never removes a live one. */
  sweep(nowMs: number): number {
    const removed = this.#sweep.run(nowMs, SWEEP_BATCH).changes;
    this.#live -= removed;
    return removed;
  }

  close(): void {
    this.#database.close();
  }
}
