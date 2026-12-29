/**
 * Every operation a worker database answers, as plain functions over a `SqliteHandle`: the worker runs them one message
 * at a time, and a unit test runs them with no thread at all. Each is ONE indexed statement or ONE bounded transaction;
 * none holds state, and none reads a clock (the caller's `now` arrives with the call).
 */
import { createHash } from 'node:crypto';
import type { LedgerReceipt } from '../contract/http.ts';
import { NEWER_FILE_WORDS, type SqliteHandle, type SqliteStep } from '../contract/index.ts';
import { capsOf } from '../contract/once.ts';
import { StoreDamagedError } from '../host/state/errors.ts';
import { describeFault } from '../host/state/format.ts';
import { STANDARD_SCHEMA } from './schema.ts';
import {
  type ChangesAnswer,
  type ClaimAnswer,
  counterDamaged,
  DB_LIMITS,
  type LeasedEffect,
  type Mutation,
  type MutationAnswer,
  OpFailure,
  type ReadStep,
  type ReleaseAnswer,
  SELF_CALLER,
  type StatementAnswer,
  type SweepAnswer,
  type TailAnswer,
  type UpgradeAnswer,
} from './protocol.ts';

const tablesIn = (db: SqliteHandle): number =>
  db.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'")[0]?.n ?? 0;

const SEPARATOR = '\n;\n';

/** A hash of the whole schema (standard + plugin): a file built from another one is not this store's file. */
export const schemaHash = (plugin: readonly string[]): string =>
  createHash('sha256')
    .update([...STANDARD_SCHEMA, ...plugin].join(SEPARATOR), 'utf8')
    .digest('hex');

/**
 * `schemaHash` of every prefix of the plugin list, shortest first (`[0]` is the standard tables alone), computed in one
 * pass: each prefix hash is the running hash plus one more statement, so the strings are never rebuilt.
 */
function prefixHashes(plugin: readonly string[]): readonly string[] {
  const running = createHash('sha256').update(STANDARD_SCHEMA.join(SEPARATOR), 'utf8');
  const hashes = [running.copy().digest('hex')];
  for (const statement of plugin) {
    running.update(SEPARATOR + statement, 'utf8');
    hashes.push(running.copy().digest('hex'));
  }
  return hashes;
}

function storedSchemaHash(db: SqliteHandle): string | undefined {
  try {
    const value = db.query<{ value: unknown }>("SELECT value FROM meta WHERE key = 'schema_hash' LIMIT 1")[0]?.value;
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined; // no `meta` table: not a file this store built
  }
}

/** Quoted text (a literal, a quoted name), read left to right as SQLite reads it, so what is inside one is not syntax. */
const QUOTED = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]/gu;
const TRIGGER_HEAD = /^create\s+(?:temp\s+|temporary\s+)?trigger\b/iu;

/**
 * ONE text check for every statement a schema tail, a format step's `add` and its backfill may carry: a single
 * statement with no comment. bun runs every statement of a string it is handed, so a `;` (but one trailing) would run
 * a second one, and a comment is where a shape check goes to be fooled. A trigger's body is the one place a `;` is
 * part of ONE statement: its first `; END` must be the very end, so nothing can follow it.
 */
function unsafeText(statement: string): string | undefined {
  const text = statement.replace(QUOTED, "''").trim();
  if (/--|\/\*/u.test(text)) return 'it holds a comment (-- or a slash-star), which is not allowed';
  const body = text.replace(/;$/u, '');
  if (!body.includes(';')) return undefined;
  const end = /;\s*end\s*$/iu.exec(body);
  if (TRIGGER_HEAD.test(body) && end !== null && body.search(/;\s*end\b/iu) === end.index) return undefined;
  return 'it holds more than one statement (a ; before the end)';
}

/**
 * What a tail statement may be: CREATE TABLE / INDEX / VIEW / TRIGGER, or a full-text table
 * (`CREATE VIRTUAL TABLE <name> USING fts5(...)`), never ALTER, DROP or a write, read off its head. An fts5 table is
 * additive like any CREATE TABLE: it adds a name and its shadow tables and changes no existing row. The module is pinned
 * to `fts5` (a virtual table over another module, or over a loadable extension, is refused), and the statement is still
 * ONE statement with no comment ({@link unsafeText}).
 */
const CREATE_HEAD = /^create\s+(?:unique\s+)?(?:table|index|view|trigger)\b/iu;
const CREATE_FTS5_HEAD = /^create\s+virtual\s+table\s+(?:"[^"]+"|\w+)\s+using\s+fts5\s*\(/iu;
const isCreate = (statement: string): boolean => {
  const head = statement.trimStart();
  return unsafeText(statement) === undefined && (CREATE_HEAD.test(head) || CREATE_FTS5_HEAD.test(head));
};

/** What a format step's added column may be: ADD COLUMN only (the type already says so), and nothing that makes SQLite scan the table. */
const ADD_COLUMN = /^alter\s+table\s+("[^"]+"|\w+)\s+add\s+column\s+("[^"]+"|\w+)/iu;
const SCANS_TABLE = /\b(?:check|generated|references)\b|\bas\s*\(/iu;
const NOT_NULL = /\bnot\s+null\b/iu;
const HAS_DEFAULT = /\bdefault\b/iu;

const bare = (name: string): string => name.replace(/^"|"$/gu, '').toLowerCase();

/** The (table, column) pairs a step's `add` creates, lower-cased. */
const addedColumns = (add: readonly string[]): ReadonlySet<string> =>
  new Set(
    add.flatMap(statement => {
      const match = ADD_COLUMN.exec(statement.trimStart());
      return match === null ? [] : [`${bare(match[1] as string)}.${bare(match[2] as string)}`];
    }),
  );

/** One `add` statement: ADD COLUMN (all of those first), or a CREATE (all of those last). */
function addRefusal(statement: string, afterCreate: boolean): string | undefined {
  const unsafe = unsafeText(statement);
  if (unsafe !== undefined) return unsafe;
  const text = statement.trimStart();
  if (CREATE_HEAD.test(text)) return undefined;
  if (!ADD_COLUMN.test(text))
    return 'only ALTER TABLE … ADD COLUMN, then CREATE TABLE / INDEX / VIEW / TRIGGER, may be a format step statement';
  if (afterCreate) return 'an ADD COLUMN must come before the CREATE statements of `add`';
  if (SCANS_TABLE.test(text))
    return 'CHECK, GENERATED and REFERENCES make SQLite scan the whole table, which could outlast opening the file';
  if (NOT_NULL.test(text) && !HAS_DEFAULT.test(text)) return 'a NOT NULL column needs a DEFAULT';
  return undefined;
}

/** The ONE documented backfill, anchored at both ends; group 1 the table, 2 the SET list, 3 the guard column. */
const BACKFILL_SHAPE =
  /^update\s+("[^"]+"|\w+)\s+set\s+([\s\S]+?)\s+where\s+rowid\s+in\s*\(\s*select\s+rowid\s+from\s+\1\s+where\s+rowid\s*>\s*\?\s+and\s+("[^"]+"|\w+)\s+is\s+null\s+order\s+by\s+rowid\s+limit\s+\?\s*\)\s+returning\s+rowid$/iu;

/** The SET list may hold no `?` and no WHERE outside parentheses (a second WHERE there would reshape the statement). */
function setListRefusal(setList: string): string | undefined {
  const masked = setList.replace(/'(?:[^']|'')*'/gu, "''");
  if (masked.includes('?')) return 'its SET list takes no parameter (only the cursor and the batch size are ?)';
  let depth = 0;
  let outside = '';
  for (const char of masked) {
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    if (depth < 0) return 'its SET list has an unbalanced )';
    if (depth === 0) outside += char;
  }
  if (depth !== 0) return 'its SET list has an unbalanced (';
  if (/\bwhere\b/iu.test(outside)) return 'its SET list holds a WHERE of its own';
  return undefined;
}

/** The shape a backfill must have so a batch is bounded and resumable; read off the text, before anything runs. */
function backfillRefusal(sql: string, added: ReadonlySet<string>): string | undefined {
  const unsafe = unsafeText(sql);
  if (unsafe !== undefined) return unsafe;
  const match = BACKFILL_SHAPE.exec(sql.trim().replace(/;$/u, '').trim());
  if (match === null)
    return 'it must be exactly UPDATE <table> SET … WHERE rowid IN (SELECT rowid FROM <table> WHERE rowid > ? AND <column> IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid';
  const refused = setListRefusal(match[2] as string);
  if (refused !== undefined) return refused;
  const guard = `${bare(match[1] as string)}.${bare(match[3] as string)}`;
  if (!added.has(guard))
    return `its guard column ${bare(match[3] as string)} must be one that \`add\` creates in ${bare(match[1] as string)}, so a row is never updated twice`;
  return undefined;
}

const tableOf = (sql: string): string => BACKFILL_SHAPE.exec(sql.trim().replace(/;$/u, '').trim())?.[1] ?? '';

function checkStep(step: SqliteStep, file: string): void {
  const first = step.add[0];
  if (first === undefined || !ADD_COLUMN.test(first.trimStart()))
    throw new Error(
      `${file}: the format step is refused, nothing was run: a sqlite step starts with at least one ALTER TABLE … ADD COLUMN; a new table alone is an append, not a format`,
    );
  let afterCreate = false;
  for (const statement of step.add) {
    const refused = addRefusal(statement, afterCreate);
    if (refused !== undefined)
      throw new Error(`${file}: the format step is refused, nothing was run: ${refused}: ${statement.trim()}`);
    afterCreate = afterCreate || CREATE_HEAD.test(statement.trimStart());
  }
  const refused = step.backfill === undefined ? undefined : backfillRefusal(step.backfill.sql, addedColumns(step.add));
  if (refused !== undefined)
    throw new Error(`${file}: the format step's backfill is refused, nothing was run: ${refused}`);
}

const CURSOR_KEY = 'upgrade_cursor';

function cursorOf(db: SqliteHandle): number | undefined {
  try {
    const value = db.query<{ value: unknown }>('SELECT value FROM meta WHERE key = ? LIMIT 1', [CURSOR_KEY])[0]?.value;
    return typeof value === 'number' ? value : undefined;
  } catch {
    return undefined;
  }
}

const versionOf = (db: SqliteHandle): number =>
  db.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version ?? 0;
/** A backfill that is still to run: the step, the format and hash it ends on, and whether it has finished or failed. */
export interface UpgradeRun {
  readonly step: SqliteStep & { readonly backfill: { readonly sql: string; readonly batch: number } };
  readonly format: number;
  /** The file's label, so a failure names it. */
  readonly file: string;
  active: boolean;
  /** Set when a batch threw: every call then answers `damaged upgrade_failed`; the cursor row stays, so a fixed release resumes. */
  failed?: string;
}

/** How far the backfill has got, 0-99 (writes are held, so the largest rowid is fixed while it runs). */
export function upgradeProgress(db: SqliteHandle, run: UpgradeRun, at = cursorOf(db) ?? 0): number {
  const top = db.query<{ top: number | null }>(`SELECT max(rowid) AS top FROM ${tableOf(run.step.backfill.sql)}`)[0]
    ?.top;
  return top === null || top === undefined || top <= 0 ? 0 : Math.min(99, Math.floor((100 * at) / top));
}

/**
 * What may be appended to the plugin's list for a file that exists. A daemon's store takes `creates` alone: a column there is a
 * FORMAT STEP. A store with no format step (`local.ts`, the Tail log) also takes a plain ADD COLUMN, metadata only like a step's.
 */
export type SchemaAppends = 'creates' | 'creates-and-columns';

/**
 * A plugin list an EARLIER release built files with, and the SQL that brings such a file to the current list. It exists for
 * ONE case: a statement of the list was EDITED while the file's format stayed put (a CHECK list that grew), so files of both
 * shapes are in the wild. A file whose stored hash is the hash of `list` runs `rebuild` in ONE transaction together with the
 * write of the hash of the FIRST `list.length` statements of the current list (what the file now is): every statement appended
 * since is then built by the normal tail (a crash leaves the old file whole and its old hash; a second open finds a current
 * prefix hash and builds only what is left). A file at a current prefix hash never meets it. `list` is WRITTEN OUT, never
 * derived from the live list (that one grows). Nothing else is accepted: any other hash is `damaged`.
 * `rebuild` is the SQLite "create new, copy, drop old, rename, recreate indexes" recipe, and it runs INSIDE the open (10 s):
 * for a table that can be large, do not use it.
 */
export interface EarlierSchema {
  /** The plugin list (without the standard tables) that release built files with: its hash is the one a file carries. */
  readonly list: readonly string[];
  /** Statements, in order, that turn a file built from `list` into one built from the current list. */
  readonly rebuild: readonly string[];
}

/**
 * The plugin's schema is an APPEND-ONLY list: add a table or an index by appending its CREATE; never edit or reorder a
 * statement. The standard tables and the plugin's own are built in a file that holds no table at all, with the hash of
 * the full list (that list may hold anything). A file that holds tables must carry the hash of the plugin list or of a
 * PREFIX of it: the longest matching prefix is what the file already has, and only the tail after it is run, in ONE
 * statement, each in its OWN transaction with the hash that holds once it has run (CORE-78: the stored hash is the
 * cursor, so a crash keeps a statement and its hash together or neither, and the next open derives exactly what is
 * left). A tail statement must be ONE statement with no comment, and a CREATE TABLE / INDEX / VIEW / TRIGGER; anything
 * else is refused by sentence before anything runs. A hash that matches no prefix (an edit, a reorder, a removal, a file
 * this store did not build) is `damaged`, never wiped, never migrated.
 *
 * OPEN IS BOUNDED (CORE-78). `openSchema` runs only the HEAD of a tail: the format step's ADD COLUMNs (metadata only) and
 * what goes with them. The appended CREATEs (a `CREATE INDEX` over a 5 GB table takes ~100 s, ten times the open
 * deadline) are returned as a {@link TailRun} that the worker builds AFTER it has said `ready`, one `tail` call per
 * statement; until it is done every call answers `upgrading` (no percent: a build has none). A fresh, empty file still
 * builds its whole schema at open in one transaction (empty tables are instant).
 *
 * The FORMAT STEP (CORE-76b, `step`): the list is the plugin's statements and then the step's `add` ones, in that order,
 * so a fresh file and an upgraded one end with the same columns and the same hash. A file at the step's `from` runs the
 * HEAD of the tail, whose `add` part is ALTER TABLE … ADD COLUMN statements, in one transaction; with no backfill that
 * transaction also writes the new format. With a backfill it writes a cursor row (`meta.upgrade_cursor = 0`) and keeps
 * the old format: the answer is the run the worker drives with `upgradeBatch`. A file that has the cursor row is
 * resumed, not damaged: any CREATE appended to the END of `add` since is built first (the {@link TailRun}), then the run
 * goes on. While a step is live, a new table or index goes at the end of `add` (never in the plugin list, which would
 * move the `add` statements a file at N was hashed with; a plugin-list CREATE that lands before an ADD COLUMN runs in
 * the head, inside the open deadline); at the next bump the whole `add` moves verbatim to the plugin list.
 *
 * It runs in the database worker (`serveWorkerDb` calls it on open), so nothing here holds the daemon's main thread.
 */
export function openSchema(
  db: SqliteHandle,
  plugin: readonly string[],
  file = 'worker-db',
  step?: SqliteStep,
  appends: SchemaAppends = 'creates',
  earlier: readonly EarlierSchema[] = [],
): { readonly run: UpgradeRun | undefined; readonly tail: TailRun } {
  if (step !== undefined) checkStep(step, file);
  const list = [...plugin, ...(step?.add ?? [])];
  const hashes = prefixHashes(list);
  const expected = hashes[list.length] as string;
  if (tablesIn(db) === 0)
    db.transaction(() => {
      if (tablesIn(db) > 0) return;
      for (const statement of [...STANDARD_SCHEMA, ...list]) db.run(statement);
      db.run("INSERT INTO meta (key, value) VALUES ('schema_hash', ?)", [expected]);
    });
  const found = storedSchemaHash(db);
  const stored = found !== undefined && !hashes.includes(found) ? rebuilt(db, plugin, found, earlier, hashes) : found;
  const have = stored === undefined ? -1 : hashes.lastIndexOf(stored);
  if (have < 0)
    throw new StoreDamagedError({
      file,
      reason: 'schema',
      // A hash this build does not know is a file another version wrote; no hash at all is not that, and keeps the old words.
      sentence:
        found === undefined
          ? `${file} has no stored schema hash, so it was not built from this schema; it is left untouched`
          : NEWER_FILE_WORDS,
    });
  const backfill = step?.backfill;
  const resumed =
    step !== undefined && backfill !== undefined && versionOf(db) === step.from && cursorOf(db) !== undefined;
  const run = (): UpgradeRun | undefined =>
    step === undefined || backfill === undefined
      ? undefined
      : { step: { ...step, backfill }, format: step.from + 1, file, active: true };
  const tail = list.slice(have).map((statement, at) => ({ statement, add: have + at >= plugin.length }));
  const columnsToo = appends === 'creates-and-columns';
  const mayAppend = (statement: string): boolean =>
    isCreate(statement) || (columnsToo && addRefusal(statement, false) === undefined);
  const refused = tail.find(entry => !entry.add && !mayAppend(entry.statement));
  if (refused !== undefined)
    throw new Error(
      `${file}: a schema statement added to an existing file must be ONE CREATE TABLE, INDEX, VIEW, TRIGGER or fts5 VIRTUAL TABLE${columnsToo ? ', or one ALTER TABLE … ADD COLUMN that scans nothing' : ''} (no ; and no comment); refused, nothing was run: ${refused.statement.trim()}`,
    );
  const columns = tail.some(entry => entry.add && !isCreate(entry.statement));
  if (columns && (step === undefined || resumed || versionOf(db) !== step.from))
    throw new Error(
      `${file}: the format step adds columns to a file at format ${step?.from} that is not mid-upgrade, and this one is ${resumed ? 'already upgrading' : `at format ${versionOf(db)}`}; refused, nothing was run`,
    );
  const pending = columns && backfill !== undefined;
  // The head ends at the last ADD COLUMN: the columns are metadata-only, so they fit the open deadline. Every CREATE after
  // it is the TAIL, built after `ready`. A CREATE BEFORE the last ADD COLUMN (a plugin-list CREATE a file skipped the
  // release of) runs in the head as it did before CORE-78: refusing it would leave that file never opening.
  const headLength = tail.reduce((last, entry, at) => (entry.add && !isCreate(entry.statement) ? at + 1 : last), 0);
  const head = tail.slice(0, headLength);
  if (head.length > 0)
    db.transaction(() => {
      for (const entry of head) db.run(entry.statement);
      if (pending) {
        db.run(`EXPLAIN ${backfill.sql}`, [0, 0]); // compiles the statement and runs nothing: a wrong one rolls the open back
        db.run('INSERT INTO meta (key, value) VALUES (?, 0)', [CURSOR_KEY]);
      } else db.run(`PRAGMA user_version = ${(step as SqliteStep).from + 1}`);
      db.run("UPDATE meta SET value = ? WHERE key = 'schema_hash'", [hashes[have + head.length]]);
    });
  const steps = tail.slice(headLength).map((entry, at) => ({
    sql: entry.statement,
    hash: hashes[have + headLength + at + 1] as string,
  }));
  return { run: pending || resumed ? run() : undefined, tail: { steps, done: 0, file } };
}

/**
 * A file whose hash is none of the current list's prefixes: when it is the hash of an {@link EarlierSchema}, its rebuild runs
 * with the hash of the current list's first `list.length` statements in ONE transaction and that hash is answered (the tail then
 * builds what was appended since); otherwise the hash comes back as it was.
 */
function rebuilt(
  db: SqliteHandle,
  plugin: readonly string[],
  stored: string,
  earlier: readonly EarlierSchema[],
  hashes: readonly string[],
): string {
  const match = earlier.find(entry => schemaHash(entry.list) === stored);
  if (match === undefined) return stored;
  if (match.list.length > plugin.length)
    throw new Error(
      `an earlier schema list (${match.list.length} statements) is longer than the current plugin list (${plugin.length}): a list is append-only`,
    );
  const now = hashes[match.list.length] as string;
  db.transaction(() => {
    for (const statement of match.rebuild) db.run(statement);
    db.run("UPDATE meta SET value = ? WHERE key = 'schema_hash'", [now]);
  });
  return now;
}

/** One deferred schema statement and the schema hash that holds once it has run. */
interface TailStep {
  readonly sql: string;
  readonly hash: string;
}

/** The appended CREATEs still to build after open (CORE-78): `done` of `steps` have run; `failed` is the sentence of the one that threw. */
export interface TailRun {
  readonly steps: readonly TailStep[];
  done: number;
  /** The file's label, so a failure names it. */
  readonly file: string;
  failed?: string;
}

/** Whether a statement of the tail is still to be built (every call but `tail` answers `upgrading` until none is). */
export const tailPending = (tail: TailRun | undefined): boolean => tail !== undefined && tail.done < tail.steps.length;

/**
 * Builds the NEXT deferred statement in ONE transaction together with the hash that holds after it: a crash keeps both
 * or neither, so a reopened file derives exactly the statements still to run (no `IF NOT EXISTS`, no marker row). One
 * statement per call keeps the worker answerable between statements. A statement that throws marks the run failed (every
 * call then answers `damaged upgrade_failed`); the statements before it stay built and stay recorded.
 */
export function runTailStep(db: SqliteHandle, tail: TailRun | undefined): TailAnswer {
  if (tail === undefined || !tailPending(tail)) return { done: true, remaining: 0 };
  const next = tail.steps[tail.done] as TailStep;
  try {
    db.transaction(() => {
      db.run(next.sql);
      db.run("UPDATE meta SET value = ? WHERE key = 'schema_hash'", [next.hash]);
    });
  } catch (error) {
    tail.failed = describeFault(error);
    throw error;
  }
  tail.done += 1;
  return { done: !tailPending(tail), remaining: tail.steps.length - tail.done };
}

/** {@link openSchema} and then every deferred statement now: for a caller with no open deadline to keep (a test, a tool). */
export function installSchema(
  db: SqliteHandle,
  plugin: readonly string[],
  file = 'worker-db',
  step?: SqliteStep,
  appends: SchemaAppends = 'creates',
): UpgradeRun | undefined {
  const opened = openSchema(db, plugin, file, step, appends);
  while (tailPending(opened.tail)) runTailStep(db, opened.tail);
  return opened.run;
}

/**
 * One backfill batch: the step's UPDATE for the next `batch` rows after the cursor, and the cursor row moved to the
 * last of them, in ONE transaction (a crash keeps both or neither, so a row is never updated twice; the statement's own
 * `IS NULL` guard is the second wall). A batch that changes nothing is the end: ONE transaction writes the format and
 * deletes the cursor (the full schema hash landed with the last tail step; the format number is written last). A batch that
 * throws marks the run failed (every call then says so) and leaves the cursor row where it was.
 */
export function upgradeBatch(db: SqliteHandle, run: UpgradeRun | undefined): UpgradeAnswer {
  if (run === undefined || !run.active) return { done: true, rows: 0, percent: 100 };
  let answer: UpgradeAnswer;
  try {
    answer = upgradeTransaction(db, run);
  } catch (error) {
    run.failed =
      error instanceof OpFailure
        ? error.failure.kind === 'failed'
          ? error.failure.message
          : error.failure.kind
        : describeFault(error);
    throw error;
  }
  if (answer.done) run.active = false;
  return answer;
}

function upgradeTransaction(db: SqliteHandle, run: UpgradeRun): UpgradeAnswer {
  return db.transaction((): UpgradeAnswer => {
    const at = cursorOf(db);
    if (at === undefined) return { done: true, rows: 0, percent: 100 };
    const rows = db.query<Record<string, unknown>>(run.step.backfill.sql, [at, run.step.backfill.batch]);
    if (rows.length === 0) {
      db.run(`PRAGMA user_version = ${run.format}`);
      db.run('DELETE FROM meta WHERE key = ?', [CURSOR_KEY]);
      return { done: true, rows: 0, percent: 100 };
    }
    let next = at;
    for (const row of rows) {
      const rowid = Object.values(row)[0];
      if (typeof rowid === 'number' && rowid > next) next = rowid;
    }
    if (next === at)
      throw new OpFailure({ kind: 'failed', message: 'the backfill did not move its cursor (RETURNING rowid)' });
    db.run('UPDATE meta SET value = ? WHERE key = ?', [next, CURSOR_KEY]);
    return { done: false, rows: rows.length, percent: upgradeProgress(db, run, next) };
  });
}

const LIMITED = /\blimit\s+(\d+|\?)/iu;
const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');

/** One read: a point read (≤ 1 MiB of JSON) or a page (≤ 256 KiB, and the statement must say LIMIT). */
export function readRows(
  db: SqliteHandle,
  sql: string,
  params: readonly unknown[],
  shape: 'point' | 'page',
): readonly unknown[] {
  if (shape === 'page' && !LIMITED.test(sql))
    throw new OpFailure({ kind: 'failed', message: 'a page read must carry a LIMIT' });
  const rows = db.query<unknown>(sql, params);
  const cap = shape === 'point' ? DB_LIMITS.pointCapBytes : DB_LIMITS.pageCapBytes;
  const bytes = bytesOf(JSON.stringify(rows));
  if (bytes > cap) throw new OpFailure({ kind: 'too-large', bytes, cap });
  return rows;
}

/**
 * Several reads in ONE transaction: what they return is one moment of the file, never a row from one version and a row from another
 * (the worker answers one message at a time, and the transaction holds the snapshot against any other connection too). Each step is
 * capped as its own read; a step that fails fails the call.
 */
export function readTx(db: SqliteHandle, steps: readonly ReadStep[]): readonly (readonly unknown[])[] {
  if (steps.length > DB_LIMITS.readTxSteps)
    throw new OpFailure({
      kind: 'failed',
      message: `a read transaction carries at most ${DB_LIMITS.readTxSteps} reads`,
    });
  return db.transaction(() => steps.map(step => readRows(db, step.sql, step.params, step.shape)));
}

const changesVersion = (db: SqliteHandle): number =>
  db.query<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'changes'")[0]?.seq ?? 0;

const deadCount = (db: SqliteHandle): number =>
  db.query<{ n: number }>("SELECT count(*) AS n FROM outbox WHERE state = 'dead'")[0]?.n ?? 0;

/** A stored result or payload over the write cap is refused before anything runs. */
function checkWrite(text: string): void {
  const bytes = bytesOf(text);
  if (bytes > DB_LIMITS.writeCapBytes) throw new OpFailure({ kind: 'too-large', bytes, cap: DB_LIMITS.writeCapBytes });
}

/** The proof a request's id went into the transaction; the store's own writes (`SELF_CALLER`) have none. */
const receiptOf = (caller: string, requestId: string): { receipt?: LedgerReceipt } =>
  caller === SELF_CALLER ? {} : { receipt: { caller, requestId } as unknown as LedgerReceipt };

/**
 * One transaction: the request's replay check, the caller's statements (guarded ones included), the change marks, the
 * request row (with the version it answers) and the outbox effects. All of it commits or none of it does (a crash
 * included: SQLite's journal decides, not this code). A guarded statement that missed, or a `RETURNING` set over its
 * cap, throws inside the transaction: nothing is stored, the request row included, so a retry runs again.
 */
export function mutate(db: SqliteHandle, now: number, mutation: Mutation): MutationAnswer {
  const { request } = mutation;
  // The type says required; a caller that is not typed gets a sentence, not a write with no id.
  if ((request as unknown) === undefined)
    throw new OpFailure({
      kind: 'failed',
      message: 'a mutation names its request (use SELF_CALLER for an internal one)',
    });
  checkWrite(request.result);
  for (const effect of mutation.outbox ?? []) checkWrite(effect.payload);
  return db.transaction(() => {
    const seen = db.query<{ digest: string; result: string; version: number }>(
      'SELECT digest, result, version FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
      [request.caller, request.requestId],
    )[0];
    if (seen !== undefined) {
      if (seen.digest !== request.digest)
        throw new OpFailure({ kind: 'conflict', caller: request.caller, requestId: request.requestId });
      return {
        replayed: true,
        result: seen.result,
        version: seen.version,
        statements: [],
        ...receiptOf(request.caller, request.requestId),
      };
    }
    if (request.caller !== SELF_CALLER) checkCallerCap(db, now, request.caller);
    const answers: StatementAnswer[] = [];
    let returned = 0;
    mutation.statements.forEach((statement, index) => {
      let answer: StatementAnswer;
      if (statement.returning === true) {
        const rows = db.query<unknown>(statement.sql, statement.params ?? []);
        returned += bytesOf(JSON.stringify(rows));
        if (returned > DB_LIMITS.returningCapBytes)
          throw new OpFailure({ kind: 'too-large', bytes: returned, cap: DB_LIMITS.returningCapBytes });
        answer = { changes: rows.length, rows };
      } else answer = { changes: db.run(statement.sql, statement.params ?? []).changes };
      if (statement.expectChanges !== undefined && answer.changes !== statement.expectChanges)
        throw new OpFailure({
          kind: 'stale',
          statement: index,
          expected: statement.expectChanges,
          changes: answer.changes,
        });
      answers.push(answer);
    });
    for (const mark of mutation.changes ?? [])
      db.run('INSERT INTO changes (entity, id, tombstone, at) VALUES (?, ?, ?, ?)', [
        mark.entity,
        mark.id,
        mark.tombstone ? 1 : 0,
        now,
      ]);
    const version = changesVersion(db);
    db.run('INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES (?, ?, ?, ?, ?, ?)', [
      request.caller,
      request.requestId,
      request.digest,
      request.result,
      version,
      now,
    ]);
    adjustHeld(db, request.caller, now, 1, bytesOf(request.result));
    for (const effect of mutation.outbox ?? [])
      db.run('INSERT OR IGNORE INTO outbox (effect_id, kind, payload) VALUES (?, ?, ?)', [
        effect.effectId,
        effect.kind,
        effect.payload,
      ]);
    return {
      replayed: false,
      result: request.result,
      version,
      statements: answers,
      ...receiptOf(request.caller, request.requestId),
    };
  });
}

/**
 * Leases the effects that are due (`pending`, `lease_until <= now`), as many as fit the answer cap (at least one: a
 * stored payload is ≤ the write cap, which is below the answer cap). An effect whose tries are used up becomes `dead`
 * here instead of being handed out again. Each claim is a new `attempts`, which is the lease token.
 * Those due at the same time go in the order they were WRITTEN (rowid), never by their id: an id is made by chance, and two answers of a
 * person given one after the other would reach their ferret the wrong way round half the time.
 */
export function claimOutbox(
  db: SqliteHandle,
  now: number,
  limit: number,
  leaseMs: number,
  maxAttempts: number = DB_LIMITS.maxAttempts,
): ClaimAnswer {
  return db.transaction(() => {
    const due = db.query<{ effect_id: string; kind: string; payload: string; attempts: number }>(
      "SELECT effect_id, kind, payload, attempts FROM outbox WHERE state = 'pending' AND lease_until <= ? ORDER BY lease_until, rowid LIMIT ?",
      [now, Math.max(1, Math.min(limit, DB_LIMITS.sweepChunk))],
    );
    const leaseUntil = now + leaseMs;
    const effects: LeasedEffect[] = [];
    let bytes = 0;
    for (const row of due) {
      if (row.attempts >= maxAttempts) {
        db.run("UPDATE outbox SET state = 'dead' WHERE effect_id = ?", [row.effect_id]);
        continue;
      }
      const effect: LeasedEffect = {
        effectId: row.effect_id,
        kind: row.kind,
        payload: row.payload,
        attempts: row.attempts + 1,
        leaseUntil,
      };
      const size = bytesOf(JSON.stringify(effect));
      // Leave room for the answer's own wrapper; the first effect always goes (it is ≤ the write cap).
      if (effects.length > 0 && bytes + size > DB_LIMITS.answerCapBytes - 1024) break;
      bytes += size;
      db.run('UPDATE outbox SET lease_until = ?, attempts = ? WHERE effect_id = ?', [
        leaseUntil,
        effect.attempts,
        row.effect_id,
      ]);
      effects.push(effect);
    }
    return { effects, dead: deadCount(db) };
  });
}

/** The holder of this lease token applied the effect downstream: forget it. A holder that lost the lease gets `lease-lost`. */
export function completeOutbox(db: SqliteHandle, effectId: string, leaseToken: number): void {
  const { changes } = db.run("DELETE FROM outbox WHERE effect_id = ? AND attempts = ? AND state = 'pending'", [
    effectId,
    leaseToken,
  ]);
  if (changes === 0) throw new OpFailure({ kind: 'lease-lost', effectId });
}

/**
 * The delivery failed: the effect may be claimed again at `retryAt` (the caller's backoff), or, when this was its last
 * try, it becomes `dead`. A stale lease token is `lease-lost`.
 */
export function releaseOutbox(
  db: SqliteHandle,
  effectId: string,
  leaseToken: number,
  retryAt: number,
  maxAttempts: number = DB_LIMITS.maxAttempts,
): ReleaseAnswer {
  return db.transaction(() => {
    const row = db.query<{ attempts: number }>(
      "SELECT attempts FROM outbox WHERE effect_id = ? AND attempts = ? AND state = 'pending' LIMIT 1",
      [effectId, leaseToken],
    )[0];
    if (row === undefined) throw new OpFailure({ kind: 'lease-lost', effectId });
    const dead = row.attempts >= maxAttempts;
    if (dead) db.run("UPDATE outbox SET state = 'dead' WHERE effect_id = ?", [effectId]);
    else db.run('UPDATE outbox SET lease_until = ? WHERE effect_id = ?', [retryAt, effectId]);
    return { dead, deadTotal: deadCount(db) };
  });
}
const floorOf = (db: SqliteHandle): number =>
  db.query<{ value: number }>("SELECT value FROM meta WHERE key = 'changes_floor' LIMIT 1")[0]?.value ?? 0;

/** Changes newer than `since`, oldest first; `reset` when the cursor is older than what the sweep still keeps. */
export function changesSince(db: SqliteHandle, since: number, limit: number): ChangesAnswer {
  const rows = db
    .query<{ version: number; entity: string; id: string; tombstone: number; at: number }>(
      'SELECT version, entity, id, tombstone, at FROM changes WHERE version > ? ORDER BY version LIMIT ?',
      [since, Math.max(1, Math.min(limit, DB_LIMITS.sweepChunk))],
    )
    .map(row => ({ ...row, tombstone: row.tombstone === 1 }));
  return { rows, reset: since < floorOf(db), version: changesVersion(db) };
}

/**
 * One chunk of the 7-day sweep: up to 500 old `requests` rows, or (none left) up to 500 old `changes` rows, in one
 * transaction. `more` says call again; the client yields to the event loop between chunks.
 */
export function sweepChunk(db: SqliteHandle, now: number): SweepAnswer {
  const before = now - DB_LIMITS.retentionMs;
  const requests = db.transaction(() => {
    const old = db.query<{ caller: string; id: string; at: number; size: number }>(
      `SELECT caller, request_id AS id, at, octet_length(result) AS size FROM requests WHERE at < ? ORDER BY at LIMIT ${DB_LIMITS.sweepChunk}`,
      [before],
    );
    const freed = new Map<string, { caller: string; at: number; rows: number; bytes: number }>();
    for (const row of old) {
      db.run('DELETE FROM requests WHERE caller = ? AND request_id = ?', [row.caller, row.id]);
      const key = heldKey(row.caller, row.at);
      const group = freed.get(key) ?? { caller: row.caller, at: row.at, rows: 0, bytes: 0 };
      freed.set(key, { ...group, rows: group.rows + 1, bytes: group.bytes + row.size });
    }
    // A bucket that cannot be read is skipped (its rows are gone all the same), so one damaged counter never stops the sweep for
    // everyone. It sits outside every window by now, so it cannot refuse anybody; the kernel says so once (`ExactlyOnce` reads for them after each sweep).
    for (const group of freed.values()) bump(db, group.caller, group.at, -group.rows, -group.bytes);
    return old.length;
  });
  if (requests > 0) return { deleted: requests, more: true };
  return db.transaction(() => {
    const top = db.query<{ top: number | null }>(
      `SELECT max(version) AS top FROM (SELECT version FROM changes WHERE at < ? ORDER BY version LIMIT ${DB_LIMITS.sweepChunk})`,
      [before],
    )[0]?.top;
    if (top === null || top === undefined) return { deleted: 0, more: false };
    const deleted = db.run('DELETE FROM changes WHERE version <= ? AND at < ?', [top, before]).changes;
    db.run("INSERT INTO meta (key, value) VALUES ('changes_floor', ?) ON CONFLICT (key) DO UPDATE SET value = ?", [
      top,
      top,
    ]);
    return { deleted, more: deleted >= DB_LIMITS.sweepChunk };
  });
}

/**
 * A caller's own cap (no global one): at most `rows` request ids and `bytes` of stored results inside the caller's window.
 * Only a NEW id is refused: a held id replays before this runs.
 *
 * The totals are RUNNING ones, kept per caller and per HOUR in `meta` (`held\n<caller>\n<hour>` = `{r, b}`), updated in the
 * same transaction as every row that is added, settled or removed. A check therefore reads at most `windowHours` small rows
 * (24 for a ferret, 168 for a person) however many rows the caller holds: summing the rows instead measured ~35-60 ms for a
 * person near the cap (M, CORE-6d round 1). The window is whole hours (a row counts until its hour leaves the window), and a
 * caller's rows that predate the totals are simply not counted (there is no backfill; a store with none starts at zero).
 */
function checkCallerCap(db: SqliteHandle, now: number, caller: string): void {
  const caps = capsOf(caller);
  const { rows, bytes } = heldBy(db, now, caller);
  if (rows >= caps.rows || bytes >= caps.bytes) throw new OpFailure({ kind: 'caller-full', caller, rows, bytes });
}

const HOUR_MS = 3_600_000;
const hourOf = (at: number): number => Math.floor(at / HOUR_MS);
/** A `\n` cannot occur in a caller name, so one caller's keys never start another's. */
const heldPrefix = (caller: string): string => `held\n${caller}\n`;
const heldKey = (caller: string, at: number): string => heldPrefix(caller) + String(hourOf(at)).padStart(10, '0');

/** A counter is two non-negative whole numbers, `{r, b}`; anything else is damaged (never read as zero, never "unlimited"). */
function parseCounter(value: unknown): { readonly r: number; readonly b: number } | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { r, b } = parsed as { r?: unknown; b?: unknown };
    return Number.isSafeInteger(r) && Number.isSafeInteger(b) && (r as number) >= 0 && (b as number) >= 0
      ? { r: r as number, b: b as number }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Adds `rows` and `bytes` (either may be negative) to the caller's total for the hour of `at`: `damaged` (and nothing written)
 * when the stored counter cannot be read or the new total would be negative. An hour that holds no row any more is removed.
 */
function bump(db: SqliteHandle, caller: string, at: number, rows: number, bytes: number): 'ok' | 'damaged' {
  if (caller === SELF_CALLER) return 'ok';
  const key = heldKey(caller, at);
  const raw = db.query<{ value: unknown }>('SELECT value FROM meta WHERE key = ? LIMIT 1', [key])[0];
  const stored = raw === undefined ? undefined : parseCounter(raw.value);
  if (raw !== undefined && stored === undefined) return 'damaged';
  const r = (stored?.r ?? 0) + rows;
  if (r <= 0) {
    // A row that predates the counters has no bucket to leave: nothing to write. Under a bucket, a total below zero is damage.
    if (stored !== undefined && r < 0) return 'damaged';
    if (stored !== undefined) db.run('DELETE FROM meta WHERE key = ?', [key]);
    return 'ok';
  }
  const b = (stored?.b ?? 0) + bytes;
  if (b < 0) return 'damaged';
  db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [
    key,
    JSON.stringify({ r, b }),
  ]);
  return 'ok';
}

/** {@link bump} in the caller's transaction: a damaged counter throws, so the whole write rolls back and that caller is refused. */
export function adjustHeld(db: SqliteHandle, caller: string, at: number, rows: number, bytes: number): void {
  if (bump(db, caller, at, rows, bytes) === 'damaged') throw new OpFailure(counterDamaged(caller));
}

/** What a caller holds inside its window: BYTES (`octet_length`, never characters) and ids, from the running totals. */
function heldBy(db: SqliteHandle, now: number, caller: string): { readonly rows: number; readonly bytes: number } {
  const first = hourOf(now - capsOf(caller).windowHours * HOUR_MS);
  const prefix = heldPrefix(caller);
  let rows = 0;
  let bytes = 0;
  for (const row of db.query<{ value: unknown }>('SELECT value FROM meta WHERE key >= ? AND key < ?', [
    prefix + String(first).padStart(10, '0'),
    prefix + 'a',
  ])) {
    const counter = parseCounter(row.value);
    if (counter === undefined) throw new OpFailure(counterDamaged(caller));
    rows += counter.r;
    bytes += counter.b;
  }
  return { rows, bytes };
}

/**
 * A result up to this size always settles: it is a state marker (`in-flight`, `unkept`, `unknown`), the row cap already bounds how
 * many a caller holds, and refusing one would leave a finished effect looking unfinished.
 */
const MARKER_BYTES = 1024;

/**
 * One request row rewritten or forgotten (see the `settle` request). The rows changed.
 *
 * The byte half of the cap is applied HERE too, where the bytes arrive (CORE-6d review B1): a begin row is a few bytes and
 * the answer lands at settle, so concurrent ids could each pass the begin check and then together hold far more than the
 * budget. The caller's OTHER rows plus this result must fit (the row being settled is replaced, not added), else
 * `caller-full` and the row is left as it was. A result up to {@link MARKER_BYTES} always settles.
 *
 * `only` (CORE-6d review r2 B1) is an exact-result guard: the row is touched only while its result is EXACTLY that text. A
 * begin writes a per-attempt nonce into its in-flight text and releases with it, so it can only ever take back the row IT
 * wrote, never a done, in-flight, unknown or unkept row an earlier attempt left.
 */
export function settleRequest(
  db: SqliteHandle,
  now: number,
  caller: string,
  requestId: string,
  digest: string | undefined,
  result: string | null,
  only?: string,
): number {
  if (result !== null) checkWrite(result);
  const guard = (digest === undefined ? '' : ' AND digest = ?') + (only === undefined ? '' : ' AND result = ?');
  const key = [caller, requestId, ...(digest === undefined ? [] : [digest]), ...(only === undefined ? [] : [only])];
  return db.transaction(() => {
    const old = db.query<{ at: number; size: number }>(
      `SELECT at, octet_length(result) AS size FROM requests WHERE caller = ? AND request_id = ?${guard} LIMIT 1`,
      key,
    )[0];
    if (old === undefined) return 0;
    const size = result === null ? 0 : bytesOf(result);
    if (caller !== SELF_CALLER && size > MARKER_BYTES) {
      const caps = capsOf(caller);
      const { rows, bytes } = heldBy(db, now, caller);
      const own = hourOf(old.at) >= hourOf(now - caps.windowHours * HOUR_MS) ? old.size : 0;
      if (bytes - own + size > caps.bytes)
        throw new OpFailure({ kind: 'caller-full', caller, rows, bytes: bytes - own + size });
    }
    if (result === null) db.run(`DELETE FROM requests WHERE caller = ? AND request_id = ?${guard}`, key);
    else db.run(`UPDATE requests SET result = ? WHERE caller = ? AND request_id = ?${guard}`, [result, ...key]);
    adjustHeld(db, caller, old.at, result === null ? -1 : 0, size - old.size);
    return 1;
  });
}
