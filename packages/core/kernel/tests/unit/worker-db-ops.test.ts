import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { NEWER_FILE_WORDS, type SqliteHandle } from '../../contract/index.ts';
import { StoreDamagedError } from '../../host/state/errors.ts';
import { answerRequest } from '../../worker-db/answer.ts';
import { requestDigest } from '../../worker-db/digest.ts';
import { STANDARD_SCHEMA } from '../../worker-db/schema.ts';
import { DB_LIMITS, OpFailure, SELF_CALLER, type WireRequest } from '../../worker-db/protocol.ts';
import {
  adjustHeld,
  claimOutbox,
  completeOutbox,
  installSchema,
  changesSince,
  mutate,
  readRows,
  readTx,
  releaseOutbox,
  settleRequest,
  schemaHash,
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
let ownCount = 0;
/** A write the store makes for itself: a deterministic request id, never a request-less write. */
const own = () => ({ caller: SELF_CALLER, requestId: `own-${++ownCount}`, digest: 'd', result: 'null' });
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

describe('worker-db outbox: leases, tokens, retry and dead letters', () => {
  const effect = { effectId: 'e1', kind: 'tell-ferret', payload: '{"to":"F1"}' };

  test('a claimed effect is leased: not claimed again until the lease ends, then attempts counts up', () => {
    const db = fresh();
    mutate(db, T0, { request: own(), statements: [insert('a')], outbox: [effect] });
    const first = claimOutbox(db, T0, 10, 30_000);
    expect(first.effects).toEqual([{ ...effect, attempts: 1, leaseUntil: T0 + 30_000 }]);
    expect(claimOutbox(db, T0 + 29_999, 10, 30_000).effects).toEqual([]);
    expect(claimOutbox(db, T0 + 30_000, 10, 30_000).effects).toMatchObject([{ effectId: 'e1', attempts: 2 }]);
  });

  test('effects due together are handed out in the order they were written, whatever their ids are', () => {
    const db = fresh();
    for (const effectId of ['z', 'm', 'a'])
      mutate(db, T0, { request: own(), statements: [], outbox: [{ ...effect, effectId }] });
    expect(claimOutbox(db, T0, 10, 1_000).effects.map(each => each.effectId)).toEqual(['z', 'm', 'a']);
  });

  test('the same effect id written twice is one effect; completing it removes it', () => {
    const db = fresh();
    mutate(db, T0, { request: own(), statements: [], outbox: [effect] });
    mutate(db, T0, { request: own(), statements: [], outbox: [effect] });
    const [leased] = claimOutbox(db, T0, 10, 1_000).effects;
    expect(claimOutbox(db, T0, 10, 1_000).effects).toEqual([]);
    completeOutbox(db, 'e1', leased?.attempts ?? -1);
    expect(claimOutbox(db, T0 + 10_000, 10, 1_000).effects).toEqual([]);
  });

  test('a holder whose lease ran out cannot complete or release an effect another claim took', () => {
    const db = fresh();
    mutate(db, T0, { request: own(), statements: [], outbox: [effect] });
    const slow = claimOutbox(db, T0, 1, 1_000).effects[0];
    const fast = claimOutbox(db, T0 + 1_000, 1, 1_000).effects[0];
    expect([slow?.attempts, fast?.attempts]).toEqual([1, 2]);
    expect(failure(() => completeOutbox(db, 'e1', 1))).toEqual({ kind: 'lease-lost', effectId: 'e1' });
    expect(failure(() => releaseOutbox(db, 'e1', 1, T0 + 5_000))).toEqual({ kind: 'lease-lost', effectId: 'e1' });
    expect(db.query<{ n: number }>('SELECT count(*) AS n FROM outbox')[0]?.n).toBe(1);
    completeOutbox(db, 'e1', 2);
    expect(db.query<{ n: number }>('SELECT count(*) AS n FROM outbox')[0]?.n).toBe(0);
  });

  test('release sets the retry time: not claimed before it, claimed at it', () => {
    const db = fresh();
    mutate(db, T0, { request: own(), statements: [], outbox: [effect] });
    const leased = claimOutbox(db, T0, 1, 60_000).effects[0];
    expect(releaseOutbox(db, 'e1', leased?.attempts ?? -1, T0 + 5_000)).toEqual({ dead: false, deadTotal: 0 });
    expect(claimOutbox(db, T0 + 4_999, 1, 60_000).effects).toEqual([]);
    expect(claimOutbox(db, T0 + 5_000, 1, 60_000).effects).toMatchObject([{ effectId: 'e1', attempts: 2 }]);
  });

  test('after maxAttempts tries an effect is dead: released or expired, it is never claimed again and is counted', () => {
    const db = fresh();
    mutate(db, T0, { request: own(), statements: [], outbox: [effect, { ...effect, effectId: 'e2' }] });
    let now = T0;
    for (let tries = 1; tries <= 3; tries++) {
      const batch = claimOutbox(db, now, 10, 1_000, 3).effects;
      expect(batch.map(e => e.attempts)).toEqual([tries, tries]);
      // e1 reports its failure; e2's holder just vanishes (its lease expires)
      const released = releaseOutbox(db, 'e1', tries, now, 3);
      expect(released.dead).toBe(tries === 3);
      now += 1_000;
    }
    const after = claimOutbox(db, now, 10, 1_000, 3);
    expect(after.effects).toEqual([]);
    expect(after.dead).toBe(2);
  });

  test('a claim stops at the answer cap but always hands out one effect', () => {
    const db = fresh();
    const payload = 'p'.repeat(DB_LIMITS.writeCapBytes - 100);
    mutate(db, T0, {
      request: own(),
      statements: [],
      outbox: Array.from({ length: 8 }, (_, i) => ({ effectId: `big-${i}`, kind: 'k', payload })),
    });
    const claimed = claimOutbox(db, T0, 500, 10_000);
    expect(claimed.effects.length).toBeGreaterThanOrEqual(1);
    expect(claimed.effects.length).toBeLessThan(8);
    expect(Buffer.byteLength(JSON.stringify(claimed))).toBeLessThanOrEqual(DB_LIMITS.answerCapBytes);
    // the rest stays claimable
    expect(claimOutbox(db, T0, 500, 10_000).effects.length).toBeGreaterThanOrEqual(1);
  });
});

describe('worker-db changes: versions, tombstones, 7 days', () => {
  test('changes carry a rising version and a tombstone flag; since= gives only what is newer', () => {
    const db = fresh();
    mutate(db, T0, { request: own(), statements: [], changes: [{ entity: 'card', id: 'a', tombstone: false }] });
    const second = mutate(db, T0 + 1, {
      request: own(),
      statements: [],
      changes: [{ entity: 'card', id: 'a', tombstone: true }],
    });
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
        request: own(),
        statements: [],
        changes: Array.from({ length: 400 }, (_, i) => ({ entity: 'card', id: `c${batch}-${i}`, tombstone: false })),
      });
    mutate(db, old + DB_LIMITS.retentionMs, {
      request: own(),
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
    // 1 200 change rows and the 3 old request rows that went with them
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(1_203);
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

describe('worker-db read transactions: several reads, one moment', () => {
  const step = (sql: string, params: unknown[] = [], shape: 'point' | 'page' = 'point') => ({ sql, params, shape });

  test('the reads come back in the order asked, in one transaction', () => {
    const db = fresh();
    db.run('INSERT INTO cards VALUES (?, ?)', ['a', 'one']);
    let open = 0;
    const seen: number[] = [];
    const spy: SqliteHandle = {
      ...db,
      query: (sql, params) => {
        seen.push(open);
        return db.query(sql, params);
      },
      transaction: fn => {
        open += 1;
        try {
          return db.transaction(fn);
        } finally {
          open -= 1;
        }
      },
    };
    expect(
      readTx(spy, [
        step('SELECT title FROM cards WHERE id = ?', ['a']),
        step('SELECT id FROM cards LIMIT 5', [], 'page'),
      ]),
    ).toEqual([[{ title: 'one' }], [{ id: 'a' }]]);
    expect(seen).toEqual([1, 1]);
  });

  test('a step that fails fails the call, and so does too many steps', () => {
    const db = fresh();
    expect(failure(() => readTx(db, [step('SELECT 1 AS one'), step('SELECT * FROM cards', [], 'page')]))).toMatchObject(
      {
        kind: 'failed',
      },
    );
    expect(
      failure(() =>
        readTx(
          db,
          Array.from({ length: DB_LIMITS.readTxSteps + 1 }, () => step('SELECT 1')),
        ),
      ),
    ).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining(String(DB_LIMITS.readTxSteps)),
    });
  });

  test('the worker answers a readTx without the whole-answer cap: each read has its own', () => {
    const db = fresh();
    db.run('INSERT INTO cards VALUES (?, ?)', ['a', 'x'.repeat(600_000)]);
    const steps = [step('SELECT title FROM cards'), step('SELECT title FROM cards')];
    const request = { id: 1, at: T0, startedAt: 10_000, deadlineMs: 2_000, op: 'readTx', steps } as WireRequest;
    const answered = answerRequest(db, request, 12_000);
    expect(answered).toMatchObject({ ok: true });
    expect(JSON.stringify(answered).length).toBeGreaterThan(DB_LIMITS.answerCapBytes);
  });
});

describe('worker-db guarded writes: a missed expectChanges rolls everything back', () => {
  const stamp = (requestId = 'g1') => ({ caller: 'phone', requestId, digest: 'd', result: '{"ok":true}' });
  const seed = (db: SqliteHandle) => {
    db.run('CREATE TABLE IF NOT EXISTS rev_cards (id TEXT PRIMARY KEY, rev INTEGER NOT NULL)');
    db.run("INSERT INTO rev_cards VALUES ('a', 2)");
  };
  const bump = (rev: number) => ({
    sql: 'UPDATE rev_cards SET rev = rev + 1 WHERE id = ? AND rev = ?',
    params: ['a', rev],
    expectChanges: 1,
  });

  test('a stale-rev UPDATE answers stale, stores nothing (request row included) and a replay runs again', () => {
    const db = fresh();
    seed(db);
    const mutation = {
      request: stamp(),
      statements: [insert('x'), bump(1)],
      changes: [{ entity: 'card', id: 'a', tombstone: false }],
      outbox: [{ effectId: 'e1', kind: 'k', payload: '{}' }],
    };
    expect(failure(() => mutate(db, T0, mutation))).toEqual({ kind: 'stale', statement: 1, expected: 1, changes: 0 });
    for (const table of ['requests', 'changes', 'outbox', 'cards'])
      expect(db.query<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)[0]?.n).toBe(0);
    // the same request id, now with the right rev: it runs (there is no stored "ok" to replay)
    const again = mutate(db, T0 + 1, { ...mutation, statements: [insert('x'), bump(2)] });
    expect(again).toMatchObject({ replayed: false, statements: [{ changes: 1 }, { changes: 1 }] });
    expect(db.query<{ rev: number }>("SELECT rev FROM rev_cards WHERE id = 'a'")[0]?.rev).toBe(3);
  });

  test('the answer carries per-statement changes and the RETURNING rows', () => {
    const db = fresh();
    const answer = mutate(db, T0, {
      request: stamp('r'),
      statements: [
        insert('a'),
        { sql: "UPDATE cards SET title = 'z' WHERE id = 'a' RETURNING id, title", returning: true, expectChanges: 1 },
      ],
    });
    expect(answer.statements).toEqual([{ changes: 1 }, { changes: 1, rows: [{ id: 'a', title: 'z' }] }]);
  });

  test('RETURNING rows over the cap roll the mutation back as too-large', () => {
    const db = fresh();
    const fat = 'x'.repeat(DB_LIMITS.returningCapBytes);
    expect(
      failure(() =>
        mutate(db, T0, {
          request: stamp('big'),
          statements: [{ sql: 'INSERT INTO cards VALUES (?, ?) RETURNING title', params: ['a', fat], returning: true }],
        }),
      ),
    ).toMatchObject({ kind: 'too-large', cap: DB_LIMITS.returningCapBytes });
    expect(count(db)).toBe(0);
  });
});

describe('worker-db requests: required, capped, versioned', () => {
  test('a mutation with no request is refused (an internal write names SELF_CALLER)', () => {
    const db = fresh();
    expect(failure(() => mutate(db, T0, { statements: [insert('a')] } as never))).toMatchObject({ kind: 'failed' });
    expect(count(db)).toBe(0);
  });

  test('a replay answers the version of the first answer, not today’s', () => {
    const db = fresh();
    const request = { caller: 'phone', requestId: 'v1', digest: 'd', result: '{}' };
    const mark = { entity: 'card', id: 'a', tombstone: false };
    const first = mutate(db, T0, { request, statements: [], changes: [mark] });
    mutate(db, T0 + 1, { request: own(), statements: [], changes: [mark, mark] });
    const replay = mutate(db, T0 + 2, { request, statements: [] });
    expect(first.version).toBe(1);
    expect(replay).toMatchObject({ replayed: true, version: 1, statements: [] });
    expect(changesSince(db, 0, 10).version).toBe(3);
  });

  test('a stored result and an outbox payload over the write cap are too-large and nothing runs', () => {
    const db = fresh();
    const big = 'x'.repeat(DB_LIMITS.writeCapBytes + 1);
    const request = { caller: 'c', requestId: 'cap', digest: 'd', result: big };
    expect(failure(() => mutate(db, T0, { request, statements: [insert('a')] }))).toMatchObject({
      kind: 'too-large',
      cap: DB_LIMITS.writeCapBytes,
    });
    expect(
      failure(() =>
        mutate(db, T0, {
          request: { ...request, result: '{}' },
          statements: [insert('a')],
          outbox: [{ effectId: 'e', kind: 'k', payload: big }],
        }),
      ),
    ).toMatchObject({ kind: 'too-large' });
    expect(count(db)).toBe(0);
  });
});

describe('worker-db digest: one canonical form', () => {
  test('key order and nesting order do not change the digest; a different value does', () => {
    expect(requestDigest({ a: 1, b: { c: [1, 2], d: 'x' } })).toBe(requestDigest({ b: { d: 'x', c: [1, 2] }, a: 1 }));
    expect(requestDigest({ a: 1 })).not.toBe(requestDigest({ a: 2 }));
    expect(requestDigest({ a: 1 })).toMatch(/^[0-9a-f]{64}$/u);
  });

  test('a payload with no canonical form is a bug in the caller and throws', () => {
    expect(() => requestDigest({ a: Number.NaN })).toThrow(RangeError);
  });
});

describe('worker-db schema hash: a file built from another schema is damaged, never wiped', () => {
  const plugin = ['CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT NOT NULL)'];

  test('opening again with the same schema is fine and writes nothing new', () => {
    const db = memory();
    installSchema(db, plugin);
    installSchema(db, plugin);
    expect(db.query<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_hash'")).toEqual([
      { value: schemaHash(plugin) },
    ]);
  });

  test('a changed plugin schema, or a file without the hash, answers StoreDamagedError and leaves the file as it was', () => {
    const db = memory();
    installSchema(db, plugin);
    const changed = ['CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT)'];
    expect(() => installSchema(db, changed, 'x.sqlite')).toThrow(StoreDamagedError);
    expect(db.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE sql LIKE '%title TEXT)'")[0]?.n).toBe(
      0,
    );
    const bare = memory();
    bare.run('CREATE TABLE precious (v TEXT)');
    expect(() => installSchema(bare, plugin)).toThrow(StoreDamagedError);
    expect(bare.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'")[0]?.n).toBe(1);
  });
});

describe('worker-db schema: a file another version wrote says so, real damage keeps its words', () => {
  const older = ['CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT NOT NULL)'];
  const newer = [...older, 'CREATE TABLE loops_extra (id TEXT PRIMARY KEY)'];
  const damageOf = (open: () => unknown): { file: string; reason: string; sentence: string } => {
    try {
      open();
    } catch (error) {
      if (error instanceof StoreDamagedError) return error.damage;
    }
    throw new Error('the open was not refused as damaged');
  };

  test('a filled file with one more table, opened by the older build, says it was changed by another version and is untouched', () => {
    const db = memory();
    installSchema(db, newer);
    db.run("INSERT INTO cards (id, title) VALUES ('a', 'kept')");
    const tables = db.query('SELECT name, sql FROM sqlite_master ORDER BY name');
    const hash = db.query("SELECT value FROM meta WHERE key = 'schema_hash'");
    const damage = damageOf(() => installSchema(db, older, 'board.sqlite'));
    expect(damage).toEqual({ file: 'board.sqlite', reason: 'schema', sentence: NEWER_FILE_WORDS });
    expect(NEWER_FILE_WORDS).toBe(
      'This file was changed by another version of Ferretry, probably a newer one. Nothing is lost and nothing was changed here. Update Ferretry to use it again.',
    );
    expect(db.query('SELECT id, title FROM cards')).toEqual([{ id: 'a', title: 'kept' }]);
    expect(db.query('SELECT name, sql FROM sqlite_master ORDER BY name')).toEqual(tables);
    expect(db.query("SELECT value FROM meta WHERE key = 'schema_hash'")).toEqual(hash);
  });

  test('a file with no stored hash is not called a newer one: it keeps its own words', () => {
    const bare = memory();
    bare.run('CREATE TABLE precious (v TEXT)');
    const damage = damageOf(() => installSchema(bare, older, 'board.sqlite'));
    expect(damage.reason).toBe('schema');
    expect(damage.sentence).not.toBe(NEWER_FILE_WORDS);
    expect(damage.sentence).toContain('board.sqlite has no stored schema hash');
  });
});

describe('worker-db schema is append-only: a file upgrades by running only the tail of the list', () => {
  const A = 'CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT NOT NULL)';
  const B = 'CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)';
  const tableNames = (db: SqliteHandle): string[] =>
    db
      .query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .map(row => row.name);
  const storedHash = (db: SqliteHandle): string | undefined =>
    db.query<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_hash'")[0]?.value;
  const catalogue = (db: SqliteHandle): unknown => db.query('SELECT type, name, sql FROM sqlite_master ORDER BY name');

  test('a file built from [A] opens with [A, B]: B is created, the hash moves, A keeps its rows', () => {
    const db = memory();
    installSchema(db, [A]);
    db.run("INSERT INTO cards (id, title) VALUES ('c1', 'kept')");
    installSchema(db, [A, B]);
    expect(tableNames(db)).toContain('notes');
    expect(storedHash(db)).toBe(schemaHash([A, B]));
    expect(db.query('SELECT id, title FROM cards')).toEqual([{ id: 'c1', title: 'kept' }]);
  });

  test('opening again with [A, B] writes nothing', () => {
    const db = memory();
    installSchema(db, [A]);
    installSchema(db, [A, B]);
    let writes = 0;
    const watched: SqliteHandle = {
      ...db,
      run: (sql, params) => (writes++, db.run(sql, params)),
      transaction: fn => (writes++, db.transaction(fn)),
    };
    installSchema(watched, [A, B]);
    expect(writes).toBe(0);
  });

  test("an edited statement ([A', B]) is damaged and the file stays as it was", () => {
    const db = memory();
    installSchema(db, [A]);
    const before = catalogue(db);
    expect(() => installSchema(db, ['CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT)', B], 'x.sqlite')).toThrow(
      StoreDamagedError,
    );
    expect(catalogue(db)).toEqual(before);
    expect(storedHash(db)).toBe(schemaHash([A]));
  });

  test('a reordered list ([B, A]) is damaged and the file stays as it was', () => {
    const db = memory();
    installSchema(db, [A, B]);
    const before = catalogue(db);
    expect(() => installSchema(db, [B, A], 'x.sqlite')).toThrow(StoreDamagedError);
    expect(catalogue(db)).toEqual(before);
  });

  test('a list that dropped a statement ([A] on a file built from [A, B]) is damaged', () => {
    const db = memory();
    installSchema(db, [A, B]);
    expect(() => installSchema(db, [A], 'x.sqlite')).toThrow(StoreDamagedError);
  });

  test('the tail may add a table, an index, a view and a trigger (any case)', () => {
    const db = memory();
    installSchema(db, [A]);
    const tail = [
      B,
      '  create unique index cards_title ON cards (title)',
      'CREATE VIEW titles AS SELECT title FROM cards',
      'Create Trigger notes_touch AFTER INSERT ON notes BEGIN SELECT 1; END',
    ];
    installSchema(db, [A, ...tail]);
    expect(
      db.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE name IN ('cards_title', 'titles', 'notes_touch')",
      ),
    ).toHaveLength(3);
  });

  test('a trigger whose body holds INSERT / UPDATE is accepted: only the statement start is read', () => {
    const db = memory();
    installSchema(db, [A, B]);
    const trigger =
      "CREATE TRIGGER cards_note AFTER INSERT ON cards BEGIN INSERT INTO notes (id, body) VALUES (new.id, 'x'); UPDATE notes SET body = 'y' WHERE id = new.id; END";
    installSchema(db, [A, B, trigger]);
    db.run("INSERT INTO cards (id, title) VALUES ('c1', 't')");
    expect(db.query('SELECT id, body FROM notes')).toEqual([{ id: 'c1', body: 'y' }]);
  });

  test('CREATE TABLE / INDEX IF NOT EXISTS is accepted in the tail', () => {
    const db = memory();
    installSchema(db, [A]);
    installSchema(db, [
      A,
      'CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY)',
      'create index if not exists notes_id on notes (id)',
    ]);
    expect(tableNames(db)).toContain('notes');
    expect(storedHash(db)).toBe(
      schemaHash([
        A,
        'CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY)',
        'create index if not exists notes_id on notes (id)',
      ]),
    );
  });

  test.each([
    ['ALTER', 'ALTER TABLE cards ADD COLUMN extra TEXT'],
    ['INSERT', "INSERT INTO cards (id, title) VALUES ('x', 'y')"],
    ['DROP', 'DROP TABLE cards'],
    ['UPDATE', "UPDATE cards SET title = 'z'"],
    ['DELETE', 'DELETE FROM cards'],
    ['PRAGMA', 'PRAGMA user_version = 9'],
  ])('a tail %s is refused by sentence, nothing runs, the file is untouched', (_name, statement) => {
    const db = memory();
    installSchema(db, [A]);
    db.run("INSERT INTO cards (id, title) VALUES ('c1', 'kept')");
    const before = catalogue(db);
    let message = '';
    try {
      installSchema(db, [A, B, statement], 'plugin.sqlite');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('plugin.sqlite');
    expect(message).toContain(statement);
    expect(catalogue(db)).toEqual(before);
    expect(storedHash(db)).toBe(schemaHash([A]));
    expect(db.query('SELECT id FROM cards')).toEqual([{ id: 'c1' }]);
  });

  test('a tail that fails midway (CORE-78: one statement per transaction): B stays built with its hash, the broken one leaves nothing', () => {
    const db = memory();
    installSchema(db, [A]);
    expect(() => installSchema(db, [A, B, 'CREATE TABLE broken ('], 'x.sqlite')).toThrow();
    expect(tableNames(db)).toContain('notes');
    expect(tableNames(db)).not.toContain('broken');
    expect(storedHash(db)).toBe(schemaHash([A, B]));
  });

  test('an empty file still takes anything in the full list, as before', () => {
    const db = memory();
    installSchema(db, [A, "INSERT INTO cards (id, title) VALUES ('seed', 's')"]);
    expect(db.query('SELECT id FROM cards')).toEqual([{ id: 'seed' }]);
  });

  test('a file built before this change (the hash of its then-full list) upgrades by appending', () => {
    // Built the old way: the standard tables plus the old full list, and that list's hash, by hand.
    const db = memory();
    db.transaction(() => {
      for (const statement of [...STANDARD_SCHEMA, A]) db.run(statement);
      db.run("INSERT INTO meta (key, value) VALUES ('schema_hash', ?)", [schemaHash([A])]);
    });
    db.run("INSERT INTO cards (id, title) VALUES ('old', 'row')");
    installSchema(db, [A, B]);
    expect(tableNames(db)).toContain('notes');
    expect(db.query('SELECT id FROM cards')).toEqual([{ id: 'old' }]);
    expect(storedHash(db)).toBe(schemaHash([A, B]));
  });
});

describe('worker-db answers: every answer is capped, an overdue request is not run', () => {
  const wire = (over: Partial<WireRequest> & Pick<WireRequest, 'op'>): WireRequest =>
    ({ id: 1, at: T0, startedAt: 10_000, deadlineMs: 2_000, ...over }) as WireRequest;

  test('a request dequeued after startedAt + deadline answers timeout and writes nothing; a retry then runs', () => {
    const db = fresh();
    const mutation = {
      request: { caller: 'c', requestId: 'late', digest: 'd', result: '{}' },
      statements: [insert('a')],
    };
    expect(answerRequest(db, wire({ op: 'mutate', mutation }), 12_001)).toEqual({
      kind: 'answer',
      id: 1,
      ok: false,
      failure: { kind: 'timeout' },
    });
    expect(count(db)).toBe(0);
    expect(answerRequest(db, wire({ op: 'mutate', mutation }), 12_000)).toMatchObject({ ok: true });
    expect(count(db)).toBe(1);
  });

  test('an answer over the answer cap is too-large: the backstop for every non-read answer', () => {
    const db = fresh();
    // written around the write cap on purpose: the cap on the way OUT must hold even then
    db.run("INSERT INTO outbox (effect_id, kind, payload) VALUES ('huge', 'k', ?)", [
      'x'.repeat(DB_LIMITS.answerCapBytes + 10),
    ]);
    expect(answerRequest(db, wire({ op: 'claim', limit: 5, leaseMs: 1_000, maxAttempts: 10 }), 10_001)).toMatchObject({
      ok: false,
      failure: { kind: 'too-large', cap: DB_LIMITS.answerCapBytes },
    });
  });
});

describe('worker-db per-caller caps and settle (CORE-6d)', () => {
  const at = (caller: string, id: string, result = 'r') => ({ caller, requestId: id, digest: 'd', result });
  const write = (db: SqliteHandle, now: number, caller: string, id: string, result = 'r') =>
    mutate(db, now, { request: at(caller, id, result), statements: [] });
  const rows = (db: SqliteHandle) => db.query<{ n: number }>('SELECT count(*) AS n FROM requests')[0]?.n;

  test('a ferret holds at most 4,096 ids in its 24 h window: the next new id is caller-full, a held id replays, another caller is free', () => {
    const db = fresh();
    db.transaction(() => {
      for (let i = 0; i < 4_096; i += 1)
        db.run(
          "INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES ('ferret:a', ?, 'd', 'r', 0, ?)",
          [`o${i}`, T0],
        );
    });
    adjustHeld(db, 'ferret:a', T0, 4_096, 4_096); // raw rows bypass `mutate`, so they are counted by hand
    expect(failure(() => write(db, T0, 'ferret:a', 'new'))).toMatchObject({
      kind: 'caller-full',
      caller: 'ferret:a',
      rows: 4_096,
    });
    expect(write(db, T0, 'ferret:a', 'o7')).toMatchObject({ replayed: true });
    expect(write(db, T0, 'ferret:b', 'new')).toMatchObject({ replayed: false });
    expect(write(db, T0, 'device:p', 'new')).toMatchObject({ replayed: false }); // a person has 20,000
    // An id older than the window no longer counts against the cap.
    expect(write(db, T0 + 25 * 3_600_000, 'ferret:a', 'new')).toMatchObject({ replayed: false });
  });

  test('the byte budget counts stored results: a ferret at 1 MiB is full, a person at 1 MiB is not', () => {
    const db = fresh();
    const big = 'x'.repeat(200 * 1024);
    for (let i = 0; i < 6; i += 1) {
      write(db, T0, 'ferret:big', `k${i}`, big);
      write(db, T0, 'device:big', `k${i}`, big);
    }
    expect(failure(() => write(db, T0, 'ferret:big', 'more'))).toMatchObject({
      kind: 'caller-full',
      caller: 'ferret:big',
    });
    expect(write(db, T0, 'device:big', 'more')).toMatchObject({ replayed: false });
  });

  test('a write the store makes for itself (SELF_CALLER) is never capped', () => {
    const db = fresh();
    db.transaction(() => {
      for (let i = 0; i < 5_000; i += 1)
        db.run("INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES (?, ?, 'd', 'r', 0, ?)", [
          SELF_CALLER,
          `s${i}`,
          T0,
        ]);
    });
    expect(write(db, T0, SELF_CALLER, 'one-more')).toMatchObject({ replayed: false });
  });

  test('a refused (caller-full) write stores nothing, request row included', () => {
    const db = fresh();
    db.transaction(() => {
      for (let i = 0; i < 4_096; i += 1)
        db.run(
          "INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES ('ferret:a', ?, 'd', 'r', 0, ?)",
          [`o${i}`, T0],
        );
    });
    adjustHeld(db, 'ferret:a', T0, 4_096, 4_096); // raw rows bypass `mutate`, so they are counted by hand
    const before = rows(db);
    expect(() => mutate(db, T0, { request: at('ferret:a', 'new'), statements: [insert('c1')] })).toThrow();
    expect(rows(db)).toBe(before);
    expect(count(db)).toBe(0);
  });

  test('settle rewrites one request row (digest-guarded), forgets it with null, and never writes a new row', () => {
    const db = fresh();
    write(db, T0, 'host', 'r1', '{"s":"in-flight"}');
    expect(settleRequest(db, T0, 'host', 'r1', 'other-digest', '{"s":"done"}')).toBe(0);
    expect(settleRequest(db, T0, 'host', 'r1', 'd', '{"s":"done"}')).toBe(1);
    expect(write(db, T0, 'host', 'r1', 'ignored')).toMatchObject({ replayed: true, result: '{"s":"done"}' });
    expect(settleRequest(db, T0, 'host', 'missing', 'd', '{}')).toBe(0);
    expect(rows(db)).toBe(1);
    expect(settleRequest(db, T0, 'host', 'r1', 'other-digest', null)).toBe(0);
    expect(settleRequest(db, T0, 'host', 'r1', 'd', null)).toBe(1);
    expect(rows(db)).toBe(0);
    write(db, T0, 'host', 'r2');
    expect(settleRequest(db, T0, 'host', 'r2', undefined, null)).toBe(1); // unguarded: the expired-row cleanup
  });

  test('B1: the byte cap also holds at SETTLE: a caller whose in-flight rows settle to answers over its budget gets caller-full', () => {
    const db = fresh();
    const big = 'x'.repeat(200 * 1024);
    for (let i = 0; i < 8; i += 1) write(db, T0, 'ferret:s', `k${i}`, '{"s":"in-flight","until":9}');
    const outcomes = Array.from({ length: 8 }, (_, i) => {
      try {
        return settleRequest(db, T0, 'ferret:s', `k${i}`, 'd', big);
      } catch (error) {
        if (error instanceof OpFailure) return error.failure.kind;
        throw error;
      }
    });
    expect(outcomes.filter(outcome => outcome === 1)).toHaveLength(5);
    expect(outcomes.filter(outcome => outcome === 'caller-full')).toHaveLength(3);
    const kept = db.query<{ n: number }>(
      "SELECT sum(octet_length(result)) AS n FROM requests WHERE caller = 'ferret:s'",
    )[0]?.n as number;
    expect(kept).toBeLessThanOrEqual(1024 * 1024);
    // A person (32 MiB) settles all of them; settling to null and to a SELF row is never capped.
    for (let i = 0; i < 8; i += 1) write(db, T0, 'device:s', `k${i}`, '{"s":"in-flight","until":9}');
    for (let i = 0; i < 8; i += 1) expect(settleRequest(db, T0, 'device:s', `k${i}`, 'd', big)).toBe(1);
    expect(settleRequest(db, T0, 'ferret:s', 'k0', 'd', null)).toBe(1);
  });

  test('B1: re-settling one row replaces its own bytes (the row is excluded from "the others")', () => {
    const db = fresh();
    const big = 'x'.repeat(200 * 1024);
    for (let i = 0; i < 4; i += 1) write(db, T0, 'ferret:r', `o${i}`, big); // 800 KiB held by others
    write(db, T0, 'ferret:r', 'k', '{"s":"in-flight","until":9}');
    expect(settleRequest(db, T0, 'ferret:r', 'k', 'd', big)).toBe(1); // 1,000 KiB: fits
    expect(settleRequest(db, T0, 'ferret:r', 'k', 'd', big)).toBe(1); // the same row again: still 1,000 KiB, not 1,200
  });

  test('N5: the byte budget counts BYTES, not characters (a 2-byte character costs 2)', () => {
    const db = fresh();
    const accented = 'é'.repeat(100 * 1024); // 100K characters, 200 KiB
    for (let i = 0; i < 5; i += 1) write(db, T0, 'ferret:e', `k${i}`, accented);
    // 5 × 200 KiB = 1,000 KiB < 1 MiB: still room. The sixth is a new id over the byte cap.
    write(db, T0, 'ferret:e', 'k5', accented);
    expect(failure(() => write(db, T0, 'ferret:e', 'k6', accented))).toMatchObject({ kind: 'caller-full' });
  });

  test('N5: the running totals follow every change: settle, release (null) and the 7-day sweep leave none behind', () => {
    const db = fresh();
    const held = () =>
      db.query<{ value: string }>("SELECT value FROM meta WHERE key LIKE 'held%'").map(row => row.value);
    write(db, T0, 'ferret:t', 'a', '{"s":"in-flight"}');
    write(db, T0, 'ferret:t', 'b', '{"s":"in-flight"}');
    expect(JSON.parse(held()[0] as string)).toEqual({ r: 2, b: 34 });
    settleRequest(db, T0, 'ferret:t', 'a', 'd', 'y'.repeat(2000));
    expect(JSON.parse(held()[0] as string)).toEqual({ r: 2, b: 2017 });
    settleRequest(db, T0, 'ferret:t', 'a', 'd', null);
    expect(JSON.parse(held()[0] as string)).toEqual({ r: 1, b: 17 });
    expect(write(db, T0 + 25 * 3_600_000, 'ferret:u', 'z')).toMatchObject({ replayed: false });
    while (sweepChunk(db, T0 + 8 * 24 * 3_600_000 + 1).more) {
      // a chunk at a time
    }
    expect(rows(db)).toBeLessThanOrEqual(1);
    sweepChunk(db, T0 + 40 * 24 * 3_600_000);
    expect(held()).toEqual([]);
  });

  test('r2 B1: settle with an exact-result guard (only) touches the row only while its result is exactly that text', () => {
    const db = fresh();
    write(db, T0, 'host', 'r1', '{"s":"in-flight","n":"a"}');
    expect(settleRequest(db, T0, 'host', 'r1', 'd', null, '{"s":"in-flight","n":"b"}')).toBe(0);
    expect(rows(db)).toBe(1);
    expect(settleRequest(db, T0, 'host', 'r1', 'd', null, '{"s":"in-flight","n":"a"}')).toBe(1);
    expect(rows(db)).toBe(0);
  });

  describe('r2 B2: a damaged per-caller counter fails closed for THAT caller only', () => {
    const key = (caller: string, at = T0) => `held\n${caller}\n${String(Math.floor(at / 3_600_000)).padStart(10, '0')}`;
    const damage = (db: SqliteHandle, caller: string, value: unknown, at = T0) =>
      db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key(caller, at), value as never]);
    const sentence = (fn: () => unknown) => {
      const failed = failure(fn) as { kind: string; message: string };
      expect(failed.kind).toBe('failed');
      expect(failed.message).toContain('request counter damaged');
      expect(failed.message).toContain('other callers are not affected');
    };
    const cases: [string, unknown][] = [
      ['a non-number', '{"r":"x","b":"y"}'],
      ['malformed JSON', '{"r":1,'],
      ['a negative number', '{"r":-1,"b":5}'],
      ['a fraction', '{"r":1.5,"b":5}'],
      ['not an object', '[1,2]'],
      ['a bare number value', 7],
    ];
    for (const [name, value] of cases) {
      test(`${name}: that caller's NEW ids are refused with a sentence, a held id still replays, another caller is free, the counter is not rewritten`, () => {
        const db = fresh();
        write(db, T0, 'ferret:a', 'held');
        damage(db, 'ferret:a', value);
        sentence(() => write(db, T0, 'ferret:a', 'new'));
        expect(write(db, T0, 'ferret:a', 'held')).toMatchObject({ replayed: true });
        expect(write(db, T0, 'ferret:b', 'new')).toMatchObject({ replayed: false });
        expect(db.query<{ value: unknown }>('SELECT value FROM meta WHERE key = ?', [key('ferret:a')])[0]?.value).toBe(
          value,
        );
        expect(rows(db)).toBe(2); // the refused id wrote nothing
        // A settle that would need the counter is refused too, and leaves the row as it was.
        sentence(() => settleRequest(db, T0, 'ferret:a', 'held', 'd', 'y'.repeat(2000)));
      });
      test(`${name}: the 7-day sweep skips the damaged bucket, finishes for everyone, and carries on`, () => {
        const db = fresh();
        write(db, T0, 'ferret:a', 'old');
        write(db, T0, 'ferret:b', 'old');
        damage(db, 'ferret:a', value);
        const later = T0 + 8 * 24 * 3_600_000;
        let more = true;
        while (more) more = sweepChunk(db, later).more;
        expect(rows(db)).toBe(0);
        expect(db.query<{ n: number }>('SELECT count(*) AS n FROM meta WHERE key = ?', [key('ferret:b')])[0]?.n).toBe(
          0,
        );
        expect(write(db, later, 'ferret:a', 'fresh')).toMatchObject({ replayed: false }); // the old hour left the window
      });
    }

    test('a would-be negative total is damage, never a silent clamp to zero', () => {
      const db = fresh();
      write(db, T0, 'ferret:n', 'a', '{"s":"in-flight"}');
      damage(db, 'ferret:n', '{"r":1,"b":3}'); // fewer bytes counted than the row holds
      sentence(() => settleRequest(db, T0, 'ferret:n', 'a', 'd', 'z'));
      expect(db.query<{ n: number }>('SELECT count(*) AS n FROM requests')[0]?.n).toBe(1);
    });

    test('a counter that is valid but has an extra key is still read (only r and b matter)', () => {
      const db = fresh();
      damage(db, 'ferret:x', '{"r":1,"b":2,"z":true}');
      expect(write(db, T0, 'ferret:x', 'new')).toMatchObject({ replayed: false });
    });
  });

  test('settle refuses a result over the write cap, and answers through answerRequest', () => {
    const db = fresh();
    write(db, T0, 'host', 'r1');
    expect(
      failure(() => settleRequest(db, T0, 'host', 'r1', 'd', 'x'.repeat(DB_LIMITS.writeCapBytes + 1))),
    ).toMatchObject({
      kind: 'too-large',
    });
    const reply = answerRequest(
      db,
      {
        id: 1,
        at: T0,
        startedAt: Date.now(),
        deadlineMs: 60_000,
        op: 'settle',
        caller: 'host',
        requestId: 'r1',
        digest: 'd',
        result: null,
      },
      Date.now(),
    );
    expect(reply).toMatchObject({ kind: 'answer', ok: true, value: 1 });
  });
});
