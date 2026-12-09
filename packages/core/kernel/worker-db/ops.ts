/**
 * Every operation a worker database answers, as plain functions over a `SqliteHandle`: the worker runs them one message
 * at a time, and a unit test runs them with no thread at all. Each is ONE indexed statement or ONE bounded transaction;
 * none holds state, and none reads a clock (the caller's `now` arrives with the call).
 */
import { createHash } from 'node:crypto';
import type { SqliteHandle } from '../contract/index.ts';
import { capsOf } from '../contract/once.ts';
import { StoreDamagedError } from '../host/state/errors.ts';
import { STANDARD_SCHEMA } from './schema.ts';
import {
  type ChangesAnswer,
  type ClaimAnswer,
  DB_LIMITS,
  type LeasedEffect,
  type Mutation,
  type MutationAnswer,
  OpFailure,
  type ReleaseAnswer,
  SELF_CALLER,
  type StatementAnswer,
  type SweepAnswer,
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

/** What a tail statement may be: CREATE TABLE / INDEX / VIEW / TRIGGER (never ALTER, DROP or a write), read off its head. */
const CREATE_HEAD = /^create\s+(?:unique\s+)?(?:table|index|view|trigger)\b/iu;
const LEADING_NOISE = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/u;
const isCreate = (statement: string): boolean => CREATE_HEAD.test(statement.replace(LEADING_NOISE, ''));

/**
 * The plugin's schema is an APPEND-ONLY list: add a table or an index by appending its CREATE; never edit or reorder a
 * statement. The standard tables and the plugin's own are built in a file that holds no table at all, with the hash of
 * the full list (that list may hold anything). A file that holds tables must carry the hash of the plugin list or of a
 * PREFIX of it: the longest matching prefix is what the file already has, and only the tail after it is run, in ONE
 * transaction, ending with the new hash. A tail statement must be a CREATE TABLE / INDEX / VIEW / TRIGGER; anything else
 * is refused by sentence before anything runs. A hash that matches no prefix (an edit, a reorder, a removal, a file this
 * store did not build) is `damaged`, never wiped, never migrated.
 *
 * It runs in the database worker (`serveWorkerDb` calls it on open), so a tail `CREATE INDEX` over a large table is the
 * worker's time and never holds the daemon's main thread.
 */
export function installSchema(db: SqliteHandle, plugin: readonly string[], file = 'worker-db'): void {
  const hashes = prefixHashes(plugin);
  const expected = hashes[plugin.length] as string;
  if (tablesIn(db) === 0)
    db.transaction(() => {
      if (tablesIn(db) > 0) return;
      for (const statement of [...STANDARD_SCHEMA, ...plugin]) db.run(statement);
      db.run("INSERT INTO meta (key, value) VALUES ('schema_hash', ?)", [expected]);
    });
  const stored = storedSchemaHash(db);
  if (stored === expected) return;
  const have = stored === undefined ? -1 : hashes.lastIndexOf(stored);
  if (have < 0)
    throw new StoreDamagedError({
      file,
      reason: 'schema',
      sentence: `${file} was not built from this schema (its stored schema hash differs); it is left untouched`,
    });
  const tail = plugin.slice(have);
  const refused = tail.find(statement => !isCreate(statement));
  if (refused !== undefined)
    throw new Error(
      `${file}: a schema statement added to an existing file must be CREATE TABLE, INDEX, VIEW or TRIGGER; refused, nothing was run: ${refused.trim()}`,
    );
  db.transaction(() => {
    for (const statement of tail) db.run(statement);
    db.run("UPDATE meta SET value = ? WHERE key = 'schema_hash'", [expected]);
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

const changesVersion = (db: SqliteHandle): number =>
  db.query<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'changes'")[0]?.seq ?? 0;

const deadCount = (db: SqliteHandle): number =>
  db.query<{ n: number }>("SELECT count(*) AS n FROM outbox WHERE state = 'dead'")[0]?.n ?? 0;

/** A stored result or payload over the write cap is refused before anything runs. */
function checkWrite(text: string): void {
  const bytes = bytesOf(text);
  if (bytes > DB_LIMITS.writeCapBytes) throw new OpFailure({ kind: 'too-large', bytes, cap: DB_LIMITS.writeCapBytes });
}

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
      return { replayed: true, result: seen.result, version: seen.version, statements: [] };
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
    for (const effect of mutation.outbox ?? [])
      db.run('INSERT OR IGNORE INTO outbox (effect_id, kind, payload) VALUES (?, ?, ?)', [
        effect.effectId,
        effect.kind,
        effect.payload,
      ]);
    return { replayed: false, result: request.result, version, statements: answers };
  });
}

/**
 * Leases the effects that are due (`pending`, `lease_until <= now`), as many as fit the answer cap (at least one: a
 * stored payload is ≤ the write cap, which is below the answer cap). An effect whose tries are used up becomes `dead`
 * here instead of being handed out again. Each claim is a new `attempts`, which is the lease token.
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
      "SELECT effect_id, kind, payload, attempts FROM outbox WHERE state = 'pending' AND lease_until <= ? ORDER BY lease_until, effect_id LIMIT ?",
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
  const requests = db.run(
    `DELETE FROM requests WHERE (caller, request_id) IN (SELECT caller, request_id FROM requests WHERE at < ? LIMIT ${DB_LIMITS.sweepChunk})`,
    [before],
  ).changes;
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
 * Counted on the (caller, request_id) key, over at most `rows` rows, so the cost is bounded by the cap and never by the
 * history. Only a NEW id is refused: a held id replays before this runs.
 */
function checkCallerCap(db: SqliteHandle, now: number, caller: string): void {
  const caps = capsOf(caller);
  const since = now - caps.windowHours * 3_600_000;
  const held = db.query<{ rows: number; bytes: number | null }>(
    'SELECT count(*) AS rows, sum(length(result)) AS bytes FROM (SELECT result FROM requests WHERE caller = ? AND at >= ? LIMIT ?)',
    [caller, since, caps.rows],
  )[0];
  const rows = held?.rows ?? 0;
  const bytes = held?.bytes ?? 0;
  if (rows >= caps.rows || bytes >= caps.bytes) throw new OpFailure({ kind: 'caller-full', caller, rows, bytes });
}

/** One request row rewritten or forgotten (see the `settle` request). The rows changed. */
export function settleRequest(
  db: SqliteHandle,
  caller: string,
  requestId: string,
  digest: string | undefined,
  result: string | null,
): number {
  if (result !== null) checkWrite(result);
  const guard = digest === undefined ? '' : ' AND digest = ?';
  const key = digest === undefined ? [caller, requestId] : [caller, requestId, digest];
  return result === null
    ? db.run(`DELETE FROM requests WHERE caller = ? AND request_id = ?${guard}`, key).changes
    : db.run(`UPDATE requests SET result = ? WHERE caller = ? AND request_id = ?${guard}`, [result, ...key]).changes;
}
