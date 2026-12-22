import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { RowsDescriptor } from '../../../../contract/index.ts';
import {
  isSavableKey,
  readRows,
  statementsOf,
  type PollRequest,
  type SqlReader,
} from '../../../../daemon/lib/tail-rows/read.ts';

/** A descriptor of the shape a database-backed harness gives: three tables, named columns, one session. */
const DESCRIPTOR: RowsDescriptor = {
  session: { table: 'session_v2', key: 'id', columns: ['time_busy', 'time_idle', 'idle_outcome', 'time_updated'] },
  messages: {
    table: 'session_message',
    session: 'session_id',
    time: 'time_updated',
    key: ['id'],
    parent: 'id',
    columns: ['id', 'type', 'time_updated', 'data'],
  },
  parts: {
    table: 'session_part',
    session: 'session_id',
    time: 'time_updated',
    key: ['message_id', 'ordinal'],
    parent: 'message_id',
    columns: ['message_id', 'ordinal', 'type', 'call_id', 'time_updated', 'data'],
  },
};

const SESSION = 'ses_demo';
const REQUEST: PollRequest = {
  session: SESSION,
  scan: {},
  overlapMs: 5000,
  overlapRows: 2000,
  openMessages: [],
  pageRows: 500,
  capRows: 20000,
};

function world() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, time_busy INTEGER, time_idle INTEGER, idle_outcome TEXT, time_updated INTEGER, tokens_input INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT, PRIMARY KEY (message_id, ordinal));
    CREATE TABLE credential (id TEXT, token TEXT);
    CREATE TABLE account (id TEXT, secret TEXT);
    INSERT INTO credential VALUES ('c', 'TOKEN-NOT-READ'); INSERT INTO account VALUES ('a', 'SECRET-NOT-READ');
    INSERT INTO session_v2 VALUES ('${SESSION}', 100, NULL, NULL, 100, 5);
  `);
  const seen: string[] = [];
  const reader: SqlReader = {
    all: (sql, params) => {
      seen.push(sql);
      return db.query(sql).all(...(params as never[])) as Record<string, unknown>[];
    },
    exec: sql => {
      seen.push(sql);
      db.exec(sql);
    },
  };
  const message = (id: string, at: number, session = SESSION) =>
    db.run('INSERT INTO session_message VALUES (?, ?, ?, 1, ?, ?, ?)', [id, session, 'assistant', at, at, '{}']);
  const part = (id: string, ordinal: number, at: number) =>
    db.run('INSERT INTO session_part VALUES (?, ?, ?, ?, NULL, ?, ?, ?)', [id, SESSION, ordinal, 'text', at, at, '{}']);
  return { db, reader, seen, message, part };
}

const idsOf = (read: ReturnType<typeof readRows>, table: 'message' | 'part') =>
  read.ok
    ? read.rows
        .filter(row => row.table === table)
        .map(row => String(row.columns.id ?? `${row.columns.message_id}#${row.columns.ordinal}`))
    : [];

describe('one poll of a database-backed conversation', () => {
  test('gives the session row, then the messages and parts, oldest first, with the named columns only', () => {
    const w = world();
    w.message('m2', 2000);
    w.message('m1', 1000);
    w.part('m1', 0, 1500);
    const read = readRows(w.reader, DESCRIPTOR, REQUEST);
    expect(read.ok && read.rows[0]).toEqual({
      table: 'session',
      columns: { time_busy: 100, time_idle: null, idle_outcome: null, time_updated: 100 },
    });
    expect(idsOf(read, 'message')).toEqual(['m1', 'm2']);
    expect(idsOf(read, 'part')).toEqual(['m1#0']);
    expect(read.ok && Object.keys(read.rows[1]?.columns ?? {})).toEqual(['id', 'type', 'time_updated', 'data']);
  });

  test('an overlap reads a row committed late (time before the position), and not one older than the overlap; it never moves the position', () => {
    const w = world();
    w.message('late', 9000);
    w.message('old', 3000);
    const scan = { messages: [10_000, 'm'] };
    const read = readRows(w.reader, DESCRIPTOR, { ...REQUEST, scan });
    expect(idsOf(read, 'message')).toEqual(['late']);
    expect(read.ok && read.scan).toEqual({ messages: [10_000, 'm'] });
  });

  test('a clock that stepped back (a position far ahead of every row) still reads what is inside the overlap, and reads from 0 for a young position', () => {
    const w = world();
    w.message('a', 1);
    const scan = { messages: [100, 'z'] };
    expect(idsOf(readRows(w.reader, DESCRIPTOR, { ...REQUEST, scan }), 'message')).toEqual(['a']);
  });

  test('the overlap is bounded: the newest rows of the window are read again, oldest first', () => {
    const w = world();
    for (let index = 0; index < 10; index += 1) w.message(`m${index}`, 9000 + index);
    const scan = { messages: [9009, 'm9'] };
    const read = readRows(w.reader, DESCRIPTOR, { ...REQUEST, scan, overlapRows: 3 });
    expect(idsOf(read, 'message')).toEqual(['m7', 'm8', 'm9']);
  });

  test('the forward read goes on strictly after the position, and the position it answers is the last row it TOOK', () => {
    const w = world();
    for (let index = 0; index < 30; index += 1) w.message(`m${String(index).padStart(2, '0')}`, 5000 + index);
    const first = readRows(w.reader, DESCRIPTOR, { ...REQUEST, capRows: 10, pageRows: 4 });
    expect(first.ok && first.truncated).toBe(true);
    expect(first.ok && first.scan).toEqual({ messages: [5009, 'm09'] });
    const second = readRows(w.reader, DESCRIPTOR, {
      ...REQUEST,
      capRows: 10,
      pageRows: 4,
      scan: first.ok ? first.scan : {},
      overlapMs: 0,
    });
    expect(idsOf(second, 'message')).toEqual(['m09', ...Array.from({ length: 10 }, (_, i) => `m${10 + i}`)]);
    expect(second.ok && second.scan).toEqual({ messages: [5019, 'm19'] });
  });

  test('a cap that cuts the messages short does not leave the parts behind: each table has its own cap and its own position', () => {
    const w = world();
    // Many messages, newer than the parts: the old shared cap was spent on the messages and the parts were never read.
    for (let index = 0; index < 30; index += 1) w.message(`m${String(index).padStart(2, '0')}`, 90_000 + index);
    for (let ordinal = 0; ordinal < 5; ordinal += 1) w.part('m00', ordinal, 1_000 + ordinal);
    const taken = { messages: new Set<string>(), parts: new Set<string>() };
    let scan = {};
    let polls = 0;
    for (; polls < 10; polls += 1) {
      const read = readRows(w.reader, DESCRIPTOR, { ...REQUEST, capRows: 10, pageRows: 4, scan });
      if (!read.ok) throw new Error('schema');
      for (const id of idsOf(read, 'message')) taken.messages.add(id);
      for (const id of idsOf(read, 'part')) taken.parts.add(id);
      scan = read.scan;
      if (!read.truncated) break;
    }
    expect(taken.messages.size).toBe(30);
    expect([...taken.parts].sort()).toEqual(['m00#0', 'm00#1', 'm00#2', 'm00#3', 'm00#4']);
    // Three polls of ten messages; the parts came with the first.
    expect(polls).toBe(3);
  });

  test('a page of rows with ONE timestamp is passed, not replayed for ever: every poll goes on, and the last one ends', () => {
    const w = world();
    for (let index = 0; index < 25; index += 1) w.message(`m${String(index).padStart(2, '0')}`, 7777);
    let scan = {};
    const taken = new Set<string>();
    const ends: boolean[] = [];
    for (let poll = 0; poll < 10; poll += 1) {
      const read = readRows(w.reader, DESCRIPTOR, { ...REQUEST, capRows: 10, pageRows: 4, scan, overlapRows: 0 });
      if (!read.ok) throw new Error('schema');
      for (const id of idsOf(read, 'message')) taken.add(id);
      scan = read.scan;
      ends.push(read.truncated);
      if (!read.truncated) break;
    }
    expect(ends).toEqual([true, true, false]);
    expect(taken.size).toBe(25);
    expect(scan).toEqual({ messages: [7777, 'm24'] });
    // Nothing new: the position stays where it is.
    const quiet = readRows(w.reader, DESCRIPTOR, { ...REQUEST, scan, overlapRows: 0 });
    expect(quiet.ok && quiet.scan).toEqual({ messages: [7777, 'm24'] });
    expect(idsOf(quiet, 'message')).toEqual([]);
  });

  test('3,000 rows in ONE millisecond all arrive, once each, across pages', () => {
    const w = world();
    for (let index = 0; index < 3000; index += 1) w.message(`m${String(index).padStart(5, '0')}`, 7777);
    const read = readRows(w.reader, DESCRIPTOR, REQUEST);
    const ids = idsOf(read, 'message');
    expect(ids).toHaveLength(3000);
    expect(new Set(ids).size).toBe(3000);
    expect(ids).toEqual([...ids].sort());
    expect(read.ok && read.truncated).toBe(false);
  });

  test('past the cap the poll stops and says it was truncated', () => {
    const w = world();
    for (let index = 0; index < 50; index += 1) w.message(`m${index}`, 1000 + index);
    const read = readRows(w.reader, DESCRIPTOR, { ...REQUEST, capRows: 20, pageRows: 8 });
    expect(read.ok && read.truncated).toBe(true);
    expect(read.ok && read.rows.filter(row => row.table === 'message')).toHaveLength(20);
  });

  test('the open messages are read by key, with every part, whatever their time', () => {
    const w = world();
    w.message('open', 10);
    w.part('open', 0, 20);
    w.part('open', 1, 30);
    w.message('other', 40_000);
    const read = readRows(w.reader, DESCRIPTOR, {
      ...REQUEST,
      scan: { messages: [40_000, 'other'] },
      openMessages: ['open'],
    });
    // A row the overlap and the key both give comes twice; the translator keeps the newest of each.
    expect([...new Set(idsOf(read, 'message'))]).toEqual(['other', 'open']);
    expect([...new Set(idsOf(read, 'part'))]).toEqual(['open#0', 'open#1']);
  });

  test('another session’s rows are never read', () => {
    const w = world();
    w.message('mine', 1000);
    w.message('theirs', 1000, 'ses_other');
    expect(idsOf(readRows(w.reader, DESCRIPTOR, REQUEST), 'message')).toEqual(['mine']);
  });

  test('every statement is one transaction around the selects, the three tables only, named columns, never * and never a credential table', () => {
    const w = world();
    w.message('m', 1000);
    w.part('m', 0, 1000);
    readRows(w.reader, DESCRIPTOR, { ...REQUEST, openMessages: ['m'] });
    expect(w.seen[0]).toBe('BEGIN');
    expect(w.seen.at(-1)).toBe('COMMIT');
    const selects = w.seen.filter(sql => sql.startsWith('SELECT'));
    expect(selects.length).toBeGreaterThanOrEqual(5);
    for (const sql of selects) {
      expect(sql).not.toContain('*');
      expect(sql).toMatch(/ FROM (session_v2|session_message|session_part) WHERE /u);
      expect(sql).not.toMatch(/credential|account|token|secret/iu);
    }
    for (const sql of statementsOf(DESCRIPTOR)) expect(sql).not.toContain('*');
  });

  test('a missing column is a schema answer, the transaction is rolled back, and the next poll works', () => {
    const w = world();
    w.message('m', 1000);
    const missing: RowsDescriptor = {
      ...DESCRIPTOR,
      messages: { ...DESCRIPTOR.messages, columns: ['id', 'no_such_column'] },
    };
    expect(readRows(w.reader, missing, REQUEST)).toEqual({ ok: false, reason: 'schema' });
    expect(w.seen).toContain('ROLLBACK');
    expect(idsOf(readRows(w.reader, DESCRIPTOR, REQUEST), 'message')).toEqual(['m']);
  });

  test('a failure that is not a schema one is rolled back and passed on', () => {
    const w = world();
    const broken: SqlReader = {
      ...w.reader,
      all: sql => {
        if (sql.includes('session_part')) throw new Error('database is locked');
        return w.reader.all(sql, []);
      },
    };
    expect(() => readRows(broken, DESCRIPTOR, REQUEST)).toThrow('database is locked');
  });

  test('a rollback that fails (the transaction was already over) does not hide the real failure', () => {
    const w = world();
    const ended: SqlReader = {
      all: () => {
        throw new Error('disk I/O error');
      },
      exec: sql => {
        if (sql === 'ROLLBACK') throw new Error('cannot rollback - no transaction is active');
      },
    };
    expect(() => readRows(ended, DESCRIPTOR, REQUEST)).toThrow('disk I/O error');
    expect(w.seen).toEqual([]);
  });

  test('a descriptor that names something that is not a plain word is refused before any SQL', () => {
    const w = world();
    const hostile: RowsDescriptor = {
      ...DESCRIPTOR,
      session: { ...DESCRIPTOR.session, table: 'session_v2; DROP TABLE x' },
    };
    expect(() => readRows(w.reader, hostile, REQUEST)).toThrow('not a plain word');
    expect(w.seen).toEqual([]);
  });
});

/** The reader never answers a position the saved state would refuse, and never leaves a table's rows undelivered (round 5, blocker 1). */
describe('a position that cannot be saved never restarts a table or stalls it', () => {
  const LONG = 'k'.repeat(401);
  const CAP = 10_000;
  const seed = (w: ReturnType<typeof world>, rows: readonly [id: string, at: number][]): void => {
    const insert = w.db.prepare('INSERT INTO session_message VALUES (?, ?, ?, 1, ?, ?, ?)');
    w.db.transaction(() => {
      for (const [id, at] of rows) insert.run(id, SESSION, 'assistant', at, at, '{}');
    })();
  };
  const FORWARD: PollRequest = { ...REQUEST, capRows: CAP, overlapMs: 0, overlapRows: 0 };
  /** Polls the way the tap does (each poll goes on from the position the last one answered) until one is not truncated. */
  const drain = (w: ReturnType<typeof world>, polls = 16) => {
    const delivered: string[] = [];
    let scan: PollRequest['scan'] = {};
    const scans: PollRequest['scan'][] = [];
    let skipped = 0;
    for (let n = 0; n < polls; n += 1) {
      const read = readRows(w.reader, DESCRIPTOR, { ...FORWARD, scan });
      if (!read.ok) throw new Error('schema');
      delivered.push(...idsOf(read, 'message'));
      scan = read.scan;
      scans.push(scan);
      if (read.skipped === true) skipped += 1;
      if (!read.truncated) return { delivered, scans, skipped, polls: n + 1 };
    }
    return { delivered, scans, skipped, polls };
  };

  test('THE REPRO: the cap is hit on row 10,000, whose key is 401 characters: row 10,001 is still delivered, and nothing restarts at row 1', () => {
    const w = world();
    seed(w, [
      ...Array.from({ length: CAP - 1 }, (_, n): [string, number] => [`m${String(n + 1).padStart(6, '0')}`, n + 1]),
      [LONG, CAP],
      ['m-after', CAP + 1],
    ]);
    const first = readRows(w.reader, DESCRIPTOR, FORWARD);
    expect(first.ok && first.truncated).toBe(true);
    expect(first.ok && first.skipped).toBeUndefined();
    // The position is the last row before the unsavable one (exact): a state the decoder reads back, never the start.
    expect(first.ok && first.scan.messages).toEqual([CAP - 1, `m${String(CAP - 1).padStart(6, '0')}`]);
    const run = drain(w);
    expect(run.skipped).toBe(0);
    // The row after the unsavable one comes, and the whole run was never more than the table and the one repeated row.
    expect(run.delivered).toContain('m-after');
    expect(run.delivered).toContain(LONG);
    expect(run.polls).toBeLessThanOrEqual(3);
    // Every position on the way is one that can be saved.
    for (const scan of run.scans)
      for (const key of [scan.messages, scan.parts]) if (key !== undefined) expect(isSavableKey(key)).toBe(true);
    w.db.close();
  });

  test('a table that ends on an unsavable row, not truncated, keeps the last position that can be saved: it is read again, never from row 1', () => {
    const w = world();
    seed(w, [
      ['m1', 1],
      ['m2', 2],
      [LONG, 3],
    ]);
    const read = readRows(w.reader, DESCRIPTOR, FORWARD);
    expect(read.ok && read.truncated).toBe(false);
    expect(read.ok && read.scan.messages).toEqual([2, 'm2']);
    w.db.close();
  });

  test('no exact position past the cap (every row taken has a key that cannot be saved): the rows are SKIPPED, announced, and the read goes on after them', () => {
    const w = world();
    const keys = (n: number) => `${String(n).padStart(6, '0')}${'x'.repeat(401)}`;
    seed(w, [
      ...Array.from({ length: CAP }, (_, n): [string, number] => [keys(n + 1), 1_000 + n]),
      ['m-after', 1_000 + CAP + 5],
    ]);
    const first = readRows(w.reader, DESCRIPTOR, FORWARD);
    expect(first.ok && first.truncated).toBe(true);
    expect(first.ok && first.skipped).toBe(true);
    expect(isSavableKey(first.ok ? first.scan.messages : undefined)).toBe(true);
    const run = drain(w);
    expect(run.skipped).toBe(1);
    expect(run.delivered).toContain('m-after');
    // It never started again: no later poll delivers a row of the first poll's.
    expect(run.delivered.filter(id => id.startsWith('000001'))).toHaveLength(1);
    w.db.close();
  });

  test('the skip steps past the millisecond and no further: a row at that millisecond not taken is the gap, a row after it is read', () => {
    const w = world();
    seed(w, [
      ...Array.from({ length: CAP }, (_, n): [string, number] => [
        `${String(n).padStart(6, '0')}${'x'.repeat(401)}`,
        5_000,
      ]),
      ['same-ms', 5_000],
      ['next-ms', 5_001],
    ]);
    const first = readRows(w.reader, DESCRIPTOR, FORWARD);
    expect(first.ok && first.skipped).toBe(true);
    const second = readRows(w.reader, DESCRIPTOR, { ...FORWARD, scan: first.ok ? first.scan : {} });
    expect(idsOf(second, 'message')).toEqual(['next-ms']);
    w.db.close();
  });
});

/** Round 6, blocker 1: SQLite gives a bound number the key column's TEXT affinity, so a numeric stand-in for "the lowest key" sorted ABOVE every key that starts with "!". */
describe('the skip orders correctly for every possible key (round 6)', () => {
  const CAP = 10_000;
  test('REAL SQLITE, the real 2,000-row overlap: 2,001 rows at t+1 whose keys begin with "!" and 2,000 rows at t+2 are ALL delivered after a skip at t', () => {
    const w = world();
    const insert = w.db.prepare('INSERT INTO session_message VALUES (?, ?, ?, 1, ?, ?, ?)');
    const t = 5_000;
    w.db.transaction(() => {
      // 10,000 rows at t whose keys cannot be saved: the cap stops the poll with no exact position past them, so it skips.
      for (let n = 0; n < CAP; n += 1)
        insert.run(`${String(n).padStart(6, '0')}${'x'.repeat(401)}`, SESSION, 'assistant', t, t, '{}');
      for (let n = 0; n < 2_001; n += 1)
        insert.run(`!${String(n).padStart(5, '0')}`, SESSION, 'assistant', t + 1, t + 1, '{}');
      for (let n = 0; n < 2_000; n += 1)
        insert.run(`r${String(n).padStart(5, '0')}`, SESSION, 'assistant', t + 2, t + 2, '{}');
    })();
    const request: PollRequest = { ...REQUEST, capRows: CAP };
    const delivered = new Set<string>();
    let scan: PollRequest['scan'] = {};
    let skipped = 0;
    for (let n = 0; n < 8; n += 1) {
      const read = readRows(w.reader, DESCRIPTOR, { ...request, scan });
      if (!read.ok) throw new Error('schema');
      for (const id of idsOf(read, 'message')) delivered.add(id);
      scan = read.scan;
      if (read.skipped === true) skipped += 1;
      if (!read.truncated) break;
    }
    expect(skipped).toBe(1);
    for (let n = 0; n < 2_001; n += 1) expect(delivered.has(`!${String(n).padStart(5, '0')}`)).toBe(true);
    for (let n = 0; n < 2_000; n += 1) expect(delivered.has(`r${String(n).padStart(5, '0')}`)).toBe(true);
    w.db.close();
  });

  test('the position a skip answers holds no key at all: a time alone, which the reader and the saved state both accept', () => {
    const w = world();
    const insert = w.db.prepare('INSERT INTO session_message VALUES (?, ?, ?, 1, ?, ?, ?)');
    w.db.transaction(() => {
      for (let n = 0; n < CAP; n += 1) insert.run(`${n}${'x'.repeat(401)}`, SESSION, 'assistant', 7, 7, '{}');
    })();
    const read = readRows(w.reader, DESCRIPTOR, { ...REQUEST, capRows: CAP });
    expect(read.ok && read.skipped).toBe(true);
    expect(read.ok && read.scan.messages).toEqual([7]);
    w.db.close();
  });
});
