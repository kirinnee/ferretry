import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { ASKS_SCHEMA } from '../../../../daemon/lib/store/schema.ts';
import {
  type AskRaw,
  ASK_INDEX_VERSION,
  askIndexStatements,
  askRawRows,
  ASK_DIRTY_PAGE,
  ASK_RESEED_PAGE,
  askReseedChunk,
  askVersionStatement,
} from '../../../../daemon/lib/store/search-schema.ts';

/** A whole reseed in one go, as the job does it in chunks: every ask marked stale, then the version recorded. */
const reseed = (db: Database, version: string): void => {
  for (const statement of [askReseedChunk(0, Number.MAX_SAFE_INTEGER), askVersionStatement(version)])
    db.run(statement.sql, statement.params as never);
};

test('the schema list builds on an empty file, in order, and seeds the two counters at zero', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA) db.run(statement);
    const names = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map(row => row.name);
    for (const table of ['asks', 'raise_keys', 'ask_tabs', 'ask_messages', 'ask_versions', 'ask_acts', 'counters'])
      expect(names).toContain(table);
    const counters = db
      .query<{ name: string; value: number }, []>('SELECT name, value FROM counters ORDER BY name')
      .all();
    expect(counters).toEqual([
      { name: 'ask-id', value: 0 },
      { name: 'owner-seq', value: 0 },
    ]);
  } finally {
    db.close();
  }
});

test('no statement is repeated: a list that is only ever appended to has each once', () => {
  expect(new Set(ASKS_SCHEMA).size).toBe(ASKS_SCHEMA.length);
});

const insertAsk = (
  db: Database,
  id: number,
  raiser: string,
  raisedBy: string,
  from: string | null,
  about: string | null,
): void => {
  db.run(
    `INSERT INTO asks (id, kind, title, why, about_kind, about_ref, from_ferret, raised_by, raiser, raised_at, summary, wording)
     VALUES (?, 'yesno', ?, 'why', ?, ?, ?, ?, ?, '2030-01-01T00:00:00.000Z', 's', 'w')`,
    [id, `Ask ${id}`, about === null ? 'machine' : 'ferret', about, from, raisedBy, raiser],
  );
};
const marks = (db: Database): { ask_id: number; ver: number; stale: number }[] =>
  db
    .query<{ ask_id: number; ver: number; stale: number }, []>(
      'SELECT ask_id, ver, stale FROM asks_fts_dirty ORDER BY ask_id',
    )
    .all();
const raw = (db: Database, id: number): AskRaw => db.query<AskRaw, number[]>(askRawRows(1, true)).get(id) as AskRaw;
/** What the job does for one ask: reads it, masks nothing (no secret here), and writes it under the version it read. */
const index = (db: Database, id: number, ver: number): void => {
  const row = raw(db, id);
  for (const statement of askIndexStatements(id, ver, row, { title: row.title, body: row.body, tabs: row.tabs }))
    db.run(statement.sql, statement.params as never);
};

test('a write only MARKS the ask: no text enters the index until the job writes the masked text', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA) db.run(statement);
    insertAsk(db, 7, 'plugin-a', 'daemon', null, null);
    db.run("INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (7, 'Plan', 0, 'the okapi plan')");
    expect(db.query('SELECT rowid FROM asks_fts').all()).toEqual([]);
    // The insert marked it, the tab marked it again: one version more.
    expect(marks(db)).toEqual([{ ask_id: 7, ver: 2, stale: 0 }]);
    db.run("UPDATE ask_tabs SET body = 'the okapi plans' WHERE ask_id = 7");
    db.run('DELETE FROM ask_tabs WHERE ask_id = 7');
    expect(marks(db)).toEqual([{ ask_id: 7, ver: 4, stale: 0 }]);
    db.run("UPDATE asks SET title = 'Renamed' WHERE id = 7");
    expect(marks(db)).toEqual([{ ask_id: 7, ver: 5, stale: 0 }]);
  } finally {
    db.close();
  }
});

test('the job writes under the version it read: an ask changed meanwhile keeps its newer mark and nothing stale is written', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA) db.run(statement);
    insertAsk(db, 7, 'plugin-a', 'daemon', null, null);
    db.run("INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (7, 'Plan', 0, 'the okapi plan')");
    const read = raw(db, 7);
    const readVersion = marks(db)[0]?.ver as number;
    db.run("UPDATE ask_tabs SET body = 'the tapir plan' WHERE ask_id = 7");
    // The job writes what it read under the version it read: the ask changed meanwhile, so nothing is written and the mark stays.
    for (const statement of askIndexStatements(7, readVersion, read, { title: 'x', body: 'x', tabs: 'okapi' }))
      db.run(statement.sql, statement.params as never);
    expect(db.query('SELECT rowid FROM asks_fts').all()).toEqual([]);
    expect(marks(db)).toHaveLength(1);
    index(db, 7, marks(db)[0]?.ver as number);
    expect(marks(db)).toEqual([]);
    const found = (word: string): unknown[] =>
      db.query('SELECT rowid AS id FROM asks_fts WHERE asks_fts MATCH ?').all(`"${word}"`);
    expect(found('tapir')).toEqual([{ id: 7 }]);
    expect(found('okapi')).toEqual([]);
  } finally {
    db.close();
  }
});

test('a file that already holds asks is behind the index until its first reseed: every ask is marked stale and the fingerprint recorded', () => {
  const db = new Database(':memory:');
  try {
    const at = ASKS_SCHEMA.findIndex(statement => statement.includes('CREATE VIRTUAL TABLE asks_fts'));
    for (const statement of ASKS_SCHEMA.slice(0, at)) db.run(statement);
    insertAsk(db, 7, 'plugin-a', 'daemon', null, null);
    insertAsk(db, 8, 'plugin-a', 'daemon', null, null);
    for (const statement of ASKS_SCHEMA.slice(at)) db.run(statement);
    // Nothing was indexed and nothing marked: the missing fingerprint is what says the index is not built.
    expect(db.query('SELECT rowid FROM asks_fts').all()).toEqual([]);
    expect(marks(db)).toEqual([]);
    expect(db.query('SELECT value FROM asks_fts_state').all()).toEqual([]);
    reseed(db, 'fp:one');
    expect(marks(db)).toEqual([
      { ask_id: 7, ver: 1, stale: 1 },
      { ask_id: 8, ver: 1, stale: 1 },
    ]);
    expect(db.query('SELECT name, value FROM asks_fts_state').all()).toEqual([
      { name: ASK_INDEX_VERSION, value: 'fp:one' },
    ]);
    // Under another set of values every ask is stale again, one version on, and indexed asks too.
    index(db, 7, 1);
    reseed(db, 'fp:two');
    expect(marks(db)).toEqual([
      { ask_id: 7, ver: 1, stale: 1 },
      { ask_id: 8, ver: 2, stale: 1 },
    ]);
    expect(db.query('SELECT value FROM asks_fts_state').all()).toEqual([{ value: 'fp:two' }]);
  } finally {
    db.close();
  }
});

test('the index writes both audiences of each ask, is idempotent, and a deleted ask leaves the index and the queue', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA) db.run(statement);
    insertAsk(db, 1, 'plugin-a', 'daemon', null, null);
    insertAsk(db, 2, 'warden', 'daemon', null, 'sub');
    insertAsk(db, 3, 'inv', 'agent', 'inv', null);
    const rows = (): unknown[] =>
      db
        .query(
          "SELECT rowid, ident, notice <> '' AS notice, audience, board, about, target FROM asks_fts ORDER BY rowid",
        )
        .all();
    for (const id of [1, 2, 3]) index(db, id, 1);
    const before = rows();
    expect(before).toEqual([
      { rowid: 1, ident: 'A1', notice: 0, audience: 0, board: null, about: null, target: null },
      { rowid: 2, ident: 'A2', notice: 1, audience: 1, board: null, about: 'sub', target: 'sub' },
      { rowid: 3, ident: 'A3', notice: 1, audience: 2, board: 'inv', about: null, target: 'inv' },
    ]);
    expect(marks(db)).toEqual([]);
    // The same ask written again under a version that is gone is nothing; a fresh mark writes it once more, to the same rows.
    db.run("UPDATE asks SET title = 'Ask 2' WHERE id = 2");
    index(db, 2, 2);
    expect(rows()).toEqual(before);
    db.run('DELETE FROM asks WHERE id = 2');
    expect(rows()).toHaveLength(2);
    expect(marks(db)).toEqual([]);
    // A job that read an ask which was deleted meanwhile finds no row: it writes nothing and leaves nothing behind.
    for (const statement of askIndexStatements(2, 1, undefined, undefined))
      db.run(statement.sql, statement.params as never);
    expect(rows()).toHaveLength(2);
  } finally {
    db.close();
  }
});

/** The plan of a statement, one line per step. */
const planOf = (db: Database, sql: string, params: readonly SQLQueryBindings[] = []): string[] =>
  db
    .query<{ detail: string }, SQLQueryBindings[]>(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map(row => row.detail);

describe('the index job reads a page of the dirty set in the order of an index, never by sorting the table', () => {
  const seeded = (): Database => {
    const db = new Database(':memory:');
    for (const statement of ASKS_SCHEMA) db.run(statement);
    return db;
  };

  test('EXPLAIN gate: neither page query scans the dirty table nor sorts it (no SCAN without an index, no TEMP B-TREE)', () => {
    const db = seeded();
    try {
      for (const [name, sql, params] of [
        ['ASK_DIRTY_PAGE', ASK_DIRTY_PAGE, []],
        ['ASK_RESEED_PAGE', ASK_RESEED_PAGE, [0]],
      ] as const) {
        const plan = planOf(db, sql, params);
        expect(
          plan.filter(line => /TEMP B-TREE/.test(line)),
          `${name}: ${plan.join(' | ')}`,
        ).toEqual([]);
        expect(
          plan.filter(line => /^SCAN (?!p$|\(subquery-\d+\)$)(?!.*USING)/.test(line)),
          `${name}: ${plan.join(' | ')}`,
        ).toEqual([]);
      }
      const plan = planOf(db, ASK_DIRTY_PAGE).join(' | ');
      expect(plan).toContain('USING INDEX asks_fts_dirty_stale');
      expect(plan).toContain('USING INDEX asks_fts_dirty_fresh');
    } finally {
      db.close();
    }
  });

  test('a page is one batch, the stale marks first and each group in id order, and each ask carries its weight', () => {
    const db = seeded();
    try {
      for (let id = 1; id <= 450; id += 1) insertAsk(db, id, 'plugin-a', 'daemon', null, null);
      // Every third ask was masked under an older set of values.
      db.run('UPDATE asks_fts_dirty SET stale = 1 WHERE ask_id % 3 = 0');
      const page = db.query<{ id: number; ver: number; weight: number }, []>(ASK_DIRTY_PAGE).all();
      expect(page).toHaveLength(200);
      const stale = Array.from({ length: 150 }, (_, n) => 3 * (n + 1));
      expect(page.slice(0, 150).map(row => row.id)).toEqual(stale);
      const fresh = page.slice(150).map(row => row.id);
      expect(fresh).toEqual([...fresh].sort((a, b) => a - b));
      expect(fresh.every(id => id % 3 !== 0)).toBe(true);
      expect(page[0]?.weight).toBe('Ask 3'.length + 'why'.length);
      // Fewer stale marks than a page: the page is filled from the ordinary writes; with none at all it is just those.
      db.run('UPDATE asks_fts_dirty SET stale = 0');
      expect(
        db
          .query<{ id: number }, []>(ASK_DIRTY_PAGE)
          .all()
          .map(row => row.id),
      ).toEqual(Array.from({ length: 200 }, (_, n) => n + 1));
      // A mark whose ask is gone weighs nothing (the job clears it).
      db.run('DELETE FROM asks_fts_dirty');
      db.run('INSERT INTO asks_fts_dirty (ask_id, ver, stale) VALUES (999, 1, 1)');
      expect(db.query(ASK_DIRTY_PAGE).all()).toEqual([{ id: 999, ver: 1, weight: 0 }]);
    } finally {
      db.close();
    }
  });

  test('a reseed page is the next batch of ids, and a chunk marks only the asks of its range', () => {
    const db = seeded();
    try {
      for (let id = 1; id <= 450; id += 1) insertAsk(db, id, 'plugin-a', 'daemon', null, null);
      db.run('DELETE FROM asks_fts_dirty');
      const page = db.query<{ id: number }, [number]>(ASK_RESEED_PAGE).all(200);
      expect(page).toHaveLength(200);
      expect([page[0]?.id, page.at(-1)?.id]).toEqual([201, 400]);
      const chunk = askReseedChunk(201, 400);
      db.run(chunk.sql, chunk.params as never);
      expect(marks(db).map(mark => mark.ask_id)).toEqual(Array.from({ length: 200 }, (_, n) => 201 + n));
      expect(db.query('SELECT value FROM asks_fts_state').all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});

/** The statements the last release built (everything before Work wiring E7a, E22's search index included): any file on disk holds one of these prefixes or more. */
const RELEASED = 28;

test('every statement appended after the last release is one CREATE, the only kind the kernel builds on an existing file', () => {
  // The worker-db opener builds an existing file's appended tail one statement at a time and refuses anything but a CREATE TABLE /
  // INDEX / VIEW / TRIGGER (an ALTER needs a format step), so an ALTER here would leave every asks.sqlite on disk unopened.
  for (const statement of ASKS_SCHEMA.slice(RELEASED))
    expect(statement.trimStart()).toMatch(/^CREATE\s+(TABLE|(UNIQUE\s+)?INDEX|VIEW|TRIGGER)\b/i);
});

test('the released prefix ends where the search index does, and everything after it is the topic and agenda objects', () => {
  expect(ASKS_SCHEMA[RELEASED - 1]).not.toContain('ask_objects');
  expect(ASKS_SCHEMA[RELEASED]).toContain('CREATE TABLE ask_objects');
});

test('ask_objects carries its columns from its one CREATE', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA) db.run(statement);
    const columns = db
      .query<{ name: string }, []>("SELECT name FROM pragma_table_info('ask_objects')")
      .all()
      .map(row => row.name);
    expect(columns).toEqual(['ask_id', 'topic_id', 'body_json', 'updated_at', 'action', 'answering', 'verify_pending']);
  } finally {
    db.close();
  }
});

test('a topic and an agenda are ordinary asks rows to the search index: written they are marked, and the job indexes them like any ask', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA) db.run(statement);
    insertAsk(db, 1, 'plugin-a', 'daemon', null, null);
    insertAsk(db, 2, 'plugin-a', 'daemon', null, null);
    db.run("UPDATE asks SET kind = 'topic', title = 'Okapi census' WHERE id = 1");
    db.run("UPDATE asks SET kind = 'agenda', title = 'Pick the tapir plan' WHERE id = 2");
    db.run(
      "INSERT INTO ask_objects (ask_id, topic_id, body_json, updated_at) VALUES (2, 1, '{}', '2030-01-01T00:00:00.000Z')",
    );
    expect(marks(db).map(mark => mark.ask_id)).toEqual([1, 2]);
    for (const mark of marks(db)) index(db, mark.ask_id, mark.ver);
    expect(marks(db)).toEqual([]);
    const found = (word: string): unknown[] =>
      db.query('SELECT rowid AS id FROM asks_fts WHERE asks_fts MATCH ?').all(`"${word}"`);
    expect(found('okapi')).toEqual([{ id: 1 }]);
    expect(found('tapir')).toEqual([{ id: 2 }]);
    // Deleting an agenda leaves the index and the queue, as for any ask.
    db.run('DELETE FROM asks WHERE id = 2');
    expect(found('tapir')).toEqual([]);
  } finally {
    db.close();
  }
});
