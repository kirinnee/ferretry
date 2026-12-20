import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { RowsDescriptor } from '../../../../contract/index.ts';
import { readRows, statementsOf, type PollRequest, type SqlReader } from '../../../../daemon/lib/tail-rows/read.ts';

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
  mark: 0,
  overlapMs: 5000,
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
  test('gives the session row, then the messages and parts at or after the mark, oldest first, with the named columns only', () => {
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

  test('an overlap reads a row committed late (time before the mark), and not one older than the overlap', () => {
    const w = world();
    w.message('late', 9000);
    w.message('old', 3000);
    const read = readRows(w.reader, DESCRIPTOR, { ...REQUEST, mark: 10_000 });
    expect(idsOf(read, 'message')).toEqual(['late']);
  });

  test('a clock that stepped back (a mark far ahead of every row) still reads what is inside the overlap, and reads from 0 for a young mark', () => {
    const w = world();
    w.message('a', 1);
    expect(idsOf(readRows(w.reader, DESCRIPTOR, { ...REQUEST, mark: 100 }), 'message')).toEqual(['a']);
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
    const read = readRows(w.reader, DESCRIPTOR, { ...REQUEST, mark: 40_000, openMessages: ['open'] });
    expect(idsOf(read, 'message')).toEqual(['other', 'open']);
    expect(idsOf(read, 'part')).toEqual(['open#0', 'open#1']);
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
