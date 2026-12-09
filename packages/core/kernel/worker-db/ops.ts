/**
 * Every operation a worker database answers, as plain functions over a `SqliteHandle`: the worker runs them one message
 * at a time, and a unit test runs them with no thread at all. Each is ONE indexed statement or ONE bounded transaction;
 * none holds state, and none reads a clock (the caller's `now` arrives with the call).
 */
import type { SqliteHandle } from '../contract/index.ts';
import { STANDARD_SCHEMA } from './schema.ts';
import {
  type ChangesAnswer,
  DB_LIMITS,
  type LeasedEffect,
  type Mutation,
  type MutationAnswer,
  OpFailure,
  type SweepAnswer,
} from './protocol.ts';

const tablesIn = (db: SqliteHandle): number =>
  db.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'")[0]?.n ?? 0;

/** The standard tables and the plugin's own are built only in a file that holds no table at all. */
export function installSchema(db: SqliteHandle, plugin: readonly string[]): void {
  if (tablesIn(db) > 0) return;
  db.transaction(() => {
    if (tablesIn(db) > 0) return;
    for (const statement of [...STANDARD_SCHEMA, ...plugin]) db.run(statement);
  });
}

const LIMITED = /\blimit\s+(\d+|\?)/iu;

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
  const bytes = Buffer.byteLength(JSON.stringify(rows));
  if (bytes > cap) throw new OpFailure({ kind: 'too-large', bytes, cap });
  return rows;
}

const changesVersion = (db: SqliteHandle): number =>
  db.query<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'changes'")[0]?.seq ?? 0;

/**
 * One transaction: the request's replay check, the caller's statements, the stored result, the change marks and the
 * outbox effects. All of it commits or none of it does (a crash included: SQLite's journal decides, not this code).
 */
export function mutate(db: SqliteHandle, now: number, mutation: Mutation): MutationAnswer {
  return db.transaction(() => {
    const { request } = mutation;
    if (request !== undefined) {
      const seen = db.query<{ digest: string; result: string }>(
        'SELECT digest, result FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
        [request.caller, request.requestId],
      )[0];
      if (seen !== undefined) {
        if (seen.digest !== request.digest)
          throw new OpFailure({ kind: 'conflict', caller: request.caller, requestId: request.requestId });
        return { replayed: true, result: seen.result, version: changesVersion(db) };
      }
    }
    for (const statement of mutation.statements) db.run(statement.sql, statement.params ?? []);
    if (request !== undefined)
      db.run('INSERT INTO requests (caller, request_id, digest, result, at) VALUES (?, ?, ?, ?, ?)', [
        request.caller,
        request.requestId,
        request.digest,
        request.result,
        now,
      ]);
    for (const mark of mutation.changes ?? [])
      db.run('INSERT INTO changes (entity, id, tombstone, at) VALUES (?, ?, ?, ?)', [
        mark.entity,
        mark.id,
        mark.tombstone ? 1 : 0,
        now,
      ]);
    for (const effect of mutation.outbox ?? [])
      db.run('INSERT OR IGNORE INTO outbox (effect_id, kind, payload) VALUES (?, ?, ?)', [
        effect.effectId,
        effect.kind,
        effect.payload,
      ]);
    return request === undefined
      ? { replayed: false, version: changesVersion(db) }
      : { replayed: false, result: request.result, version: changesVersion(db) };
  });
}

/** Leases up to `limit` effects that are not leased: the same effect is not handed out again until its lease ends. */
export function claimOutbox(db: SqliteHandle, now: number, limit: number, leaseMs: number): readonly LeasedEffect[] {
  return db.transaction(() => {
    const due = db.query<{ effect_id: string; kind: string; payload: string; attempts: number }>(
      'SELECT effect_id, kind, payload, attempts FROM outbox WHERE lease_until <= ? ORDER BY lease_until, effect_id LIMIT ?',
      [now, Math.max(1, Math.min(limit, DB_LIMITS.sweepChunk))],
    );
    const leaseUntil = now + leaseMs;
    return due.map(row => {
      db.run('UPDATE outbox SET lease_until = ?, attempts = attempts + 1 WHERE effect_id = ?', [
        leaseUntil,
        row.effect_id,
      ]);
      return {
        effectId: row.effect_id,
        kind: row.kind,
        payload: row.payload,
        attempts: row.attempts + 1,
        leaseUntil,
      };
    });
  });
}

/** The effect was applied downstream: forget it. */
export function completeOutbox(db: SqliteHandle, effectId: string): void {
  db.run('DELETE FROM outbox WHERE effect_id = ?', [effectId]);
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
