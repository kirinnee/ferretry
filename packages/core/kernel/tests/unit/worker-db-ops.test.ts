import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { SqliteHandle } from '../../contract/index.ts';
import { DB_LIMITS, OpFailure } from '../../worker-db/protocol.ts';
import {
  claimOutbox,
  completeOutbox,
  installSchema,
  changesSince,
  mutate,
  readRows,
  sweepChunk,
} from '../../worker-db/ops.ts';

function memory(): SqliteHandle {
  const database = new Database(':memory:');
  return {
    query: <Row>(sql: string, params: readonly unknown[] = []) =>
      database.query(sql).all(...(params as never[])) as Row[],
    run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
    transaction: fn => database.transaction(fn)(),
    close: () => database.close(),
  };
}

function fresh(): SqliteHandle {
  const db = memory();
  installSchema(db, ['CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT NOT NULL)']);
  return db;
}

const T0 = 1_000_000;
const insert = (id: string) => ({ sql: 'INSERT INTO cards (id, title) VALUES (?, ?)', params: [id, `t-${id}`] });
const count = (db: SqliteHandle) => db.query<{ n: number }>('SELECT count(*) AS n FROM cards')[0]?.n;

function failure(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof OpFailure) return error.failure;
    throw error;
  }
  throw new Error('expected a typed failure');
}

describe('worker-db requests: exactly once per caller + id + digest', () => {
  const stamp = (over: Partial<{ caller: string; requestId: string; digest: string; result: string }> = {}) => ({
    caller: 'phone-1',
    requestId: 'r1',
    digest: 'd1',
    result: '{"ok":1}',
    ...over,
  });

  test('the same caller + id + digest answers the stored result and writes nothing again', () => {
    const db = fresh();
    const first = mutate(db, T0, { request: stamp(), statements: [insert('a')] });
    expect(first).toMatchObject({ replayed: false, result: '{"ok":1}' });
    const again = mutate(db, T0 + 5, { request: stamp({ result: '{"other":true}' }), statements: [insert('b')] });
    expect(again).toMatchObject({ replayed: true, result: '{"ok":1}' });
    expect(count(db)).toBe(1);
  });

  test('the same id with another digest is a conflict, 409-shaped, and writes nothing', () => {
    const db = fresh();
    mutate(db, T0, { request: stamp(), statements: [insert('a')] });
    expect(failure(() => mutate(db, T0, { request: stamp({ digest: 'd2' }), statements: [insert('b')] }))).toEqual({
      kind: 'conflict',
      caller: 'phone-1',
      requestId: 'r1',
    });
    expect(count(db)).toBe(1);
  });

  test('another caller with the same id is its own request, never the first caller’s answer', () => {
    const db = fresh();
    mutate(db, T0, { request: stamp(), statements: [insert('a')] });
    const other = mutate(db, T0, {
      request: stamp({ caller: 'cli', result: '{"cli":1}' }),
      statements: [insert('b')],
    });
    expect(other).toMatchObject({ replayed: false, result: '{"cli":1}' });
    expect(count(db)).toBe(2);
  });

  test('a statement that fails rolls the whole mutation back: no row, no request, no change, no effect', () => {
    const db = fresh();
    expect(() =>
      mutate(db, T0, {
        request: stamp(),
        statements: [insert('a'), { sql: 'INSERT INTO nope VALUES (1)' }],
        changes: [{ entity: 'card', id: 'a', tombstone: false }],
        outbox: [{ effectId: 'e1', kind: 'tell', payload: '{}' }],
      }),
    ).toThrow();
    for (const table of ['cards', 'requests', 'changes', 'outbox'])
      expect(db.query<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)[0]?.n).toBe(0);
  });
});

describe('worker-db outbox: one attempt in flight per effect', () => {
  const effect = { effectId: 'e1', kind: 'tell-ferret', payload: '{"to":"F1"}' };

  test('a claimed effect is leased: not claimed again until the lease ends, then attempts counts up', () => {
    const db = fresh();
    mutate(db, T0, { statements: [insert('a')], outbox: [effect] });
    const first = claimOutbox(db, T0, 10, 30_000);
    expect(first).toEqual([{ ...effect, attempts: 1, leaseUntil: T0 + 30_000 }]);
    expect(claimOutbox(db, T0 + 29_999, 10, 30_000)).toEqual([]);
    expect(claimOutbox(db, T0 + 30_000, 10, 30_000)).toMatchObject([{ effectId: 'e1', attempts: 2 }]);
  });

  test('the same effect id written twice is one effect; completing it removes it', () => {
    const db = fresh();
    mutate(db, T0, { statements: [], outbox: [effect] });
    mutate(db, T0, { statements: [], outbox: [effect] });
    expect(claimOutbox(db, T0, 10, 1_000)).toHaveLength(1);
    completeOutbox(db, 'e1');
    expect(claimOutbox(db, T0 + 10_000, 10, 1_000)).toEqual([]);
  });
});

describe('worker-db changes: versions, tombstones, 7 days', () => {
  test('changes carry a rising version and a tombstone flag; since= gives only what is newer', () => {
    const db = fresh();
    mutate(db, T0, { statements: [], changes: [{ entity: 'card', id: 'a', tombstone: false }] });
    const second = mutate(db, T0 + 1, { statements: [], changes: [{ entity: 'card', id: 'a', tombstone: true }] });
    expect(second.version).toBe(2);
    expect(changesSince(db, 1, 100)).toEqual({
      rows: [{ version: 2, entity: 'card', id: 'a', tombstone: true, at: T0 + 1 }],
      reset: false,
      version: 2,
    });
  });

  test('a sweep keeps 7 days, removes in chunks of 500 and says reset to a cursor older than what is kept', () => {
    const db = fresh();
    const old = T0;
    for (let batch = 0; batch < 3; batch++)
      mutate(db, old, {
        statements: [],
        changes: Array.from({ length: 400 }, (_, i) => ({ entity: 'card', id: `c${batch}-${i}`, tombstone: false })),
      });
    mutate(db, old + DB_LIMITS.retentionMs, {
      statements: [],
      changes: [{ entity: 'card', id: 'fresh', tombstone: false }],
    });
    const now = old + DB_LIMITS.retentionMs + 1;
    const sizes: number[] = [];
    for (;;) {
      const chunk = sweepChunk(db, now);
      sizes.push(chunk.deleted);
      if (!chunk.more) break;
    }
    expect(Math.max(...sizes)).toBeLessThanOrEqual(DB_LIMITS.sweepChunk);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(1_200);
    expect(changesSince(db, 5, 10)).toMatchObject({ reset: true, version: 1_201 });
    expect(changesSince(db, 1_200, 10).rows).toHaveLength(1);
    expect(changesSince(db, 1_200, 10).reset).toBe(false);
  });

  test('requests older than 7 days are swept; newer ones keep answering', () => {
    const db = fresh();
    const stamp = (requestId: string) => ({ caller: 'c', requestId, digest: 'd', result: '1' });
    mutate(db, T0, { request: stamp('old'), statements: [] });
    mutate(db, T0 + DB_LIMITS.retentionMs, { request: stamp('new'), statements: [] });
    sweepChunk(db, T0 + DB_LIMITS.retentionMs + 1);
    expect(mutate(db, T0 + DB_LIMITS.retentionMs + 2, { request: stamp('new'), statements: [] }).replayed).toBe(true);
    expect(mutate(db, T0 + DB_LIMITS.retentionMs + 2, { request: stamp('old'), statements: [] }).replayed).toBe(false);
  });
});

describe('worker-db reads: caps and the LIMIT lint', () => {
  test('a point read over 1 MiB and a page over 256 KiB are too-large with the cap named', () => {
    const db = fresh();
    db.run('INSERT INTO cards VALUES (?, ?)', ['big', 'x'.repeat(DB_LIMITS.pageCapBytes + 10)]);
    expect(failure(() => readRows(db, 'SELECT * FROM cards LIMIT 10', [], 'page'))).toMatchObject({
      kind: 'too-large',
      cap: DB_LIMITS.pageCapBytes,
    });
    expect(readRows(db, 'SELECT * FROM cards WHERE id = ?', ['big'], 'point')).toHaveLength(1);
    db.run('UPDATE cards SET title = ? WHERE id = ?', ['y'.repeat(DB_LIMITS.pointCapBytes + 10), 'big']);
    expect(failure(() => readRows(db, 'SELECT * FROM cards WHERE id = ?', ['big'], 'point'))).toMatchObject({
      kind: 'too-large',
      cap: DB_LIMITS.pointCapBytes,
    });
  });

  test('a page read without a LIMIT is refused', () => {
    expect(failure(() => readRows(fresh(), 'SELECT * FROM cards', [], 'page'))).toMatchObject({ kind: 'failed' });
  });
});
