import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { ASKS_SCHEMA } from '../../../../daemon/lib/store/schema.ts';
import { ASK_INDEX_REBUILD } from '../../../../daemon/lib/store/search-schema.ts';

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

test('the full-text index is an appended tail: a file that already holds asks and tabs is filled when it runs', () => {
  const db = new Database(':memory:');
  try {
    const at = ASKS_SCHEMA.findIndex(statement => statement.includes('CREATE VIRTUAL TABLE asks_fts'));
    for (const statement of ASKS_SCHEMA.slice(0, at)) db.run(statement);
    db.run(
      "INSERT INTO asks (id, kind, title, why, about_kind, raised_by, raiser, raised_at, summary, wording) VALUES (7, 'yesno', 'Old agenda', 'old why', 'machine', 'daemon', 'p', '2026-12-01T00:00:00.000Z', 's', 'w')",
    );
    db.run("INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (7, 'Plan', 0, 'the okapi plan')");
    for (const statement of ASKS_SCHEMA.slice(at)) db.run(statement);
    const found = db
      .query<{ id: number }, [string]>('SELECT rowid AS id FROM asks_fts WHERE asks_fts MATCH ?')
      .all('"okapi"');
    expect(found).toEqual([{ id: 7 }]);
  } finally {
    db.close();
  }
});

test('the index rebuild is idempotent, repairs a damaged index, and writes both audiences of each ask', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA) db.run(statement);
    const insert = (id: number, raiser: string, raisedBy: string, from: string | null, about: string | null): void => {
      db.run(
        `INSERT INTO asks (id, kind, title, why, about_kind, about_ref, from_ferret, raised_by, raiser, raised_at, summary, wording)
         VALUES (?, 'yesno', ?, 'why', ?, ?, ?, ?, ?, '2030-01-01T00:00:00.000Z', 's', 'w')`,
        [id, `Ask ${id}`, about === null ? 'machine' : 'ferret', about, from, raisedBy, raiser],
      );
    };
    insert(1, 'plugin-a', 'daemon', null, null);
    insert(2, 'warden', 'daemon', null, 'sub');
    insert(3, 'inv', 'agent', 'inv', null);
    const rows = (): unknown[] =>
      db
        .query(
          "SELECT rowid, ident, notice <> '' AS notice, audience, board, about, target FROM asks_fts ORDER BY rowid",
        )
        .all();
    const before = rows();
    expect(before).toEqual([
      { rowid: 1, ident: 'A1', notice: 0, audience: 0, board: null, about: null, target: null },
      { rowid: 2, ident: 'A2', notice: 1, audience: 1, board: null, about: 'sub', target: 'sub' },
      { rowid: 3, ident: 'A3', notice: 1, audience: 2, board: 'inv', about: null, target: 'inv' },
    ]);
    for (const statement of ASK_INDEX_REBUILD) db.run(statement);
    for (const statement of ASK_INDEX_REBUILD) db.run(statement);
    expect(rows()).toEqual(before);
    db.run('DELETE FROM asks_fts WHERE rowid = 2');
    for (const statement of ASK_INDEX_REBUILD) db.run(statement);
    expect(rows()).toEqual(before);
  } finally {
    db.close();
  }
});
