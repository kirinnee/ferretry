import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { preparedOnOlder, takeRefused } from '../support/older-sqlite-guard.ts';

let db: Database;
beforeEach(() => {
  db = new Database(':memory:');
  db.run('CREATE TABLE items (id INTEGER PRIMARY KEY, owner TEXT, k TEXT)');
  db.run("CREATE VIRTUAL TABLE words USING fts5(text, tokenize = 'trigram')");
});
afterEach(() => db.close());

describe.skipIf((process.env.FY_OLDER_SQLITE ?? '') === '')('each statement of a test, on the older SQLite too', () => {
  test('one it cannot read is refused with its own words, whichever verb sends it', () => {
    const sql = 'SELECT (SELECT i.id FROM items i ORDER BY f.k = i.owner DESC LIMIT 1) AS item FROM items f';
    for (const send of [() => db.query(sql), () => db.prepare(sql), () => db.run(sql), () => db.exec(sql)])
      expect(send).toThrow('no such column: f.k');
    // Taken here: one that stands at the end of the run makes the whole run red.
    expect(takeRefused()).toEqual([sql]);
  });

  test('one it reads goes on to the real database, and is counted once', () => {
    const before = preparedOnOlder();
    const sql = 'SELECT count(*) AS n FROM items WHERE owner IS NOT ?1';
    expect(db.query(sql).get('a')).toEqual({ n: 0 });
    expect(db.query(sql).get('b')).toEqual({ n: 0 });
    expect(db.query("SELECT text FROM words WHERE words MATCH 'abc'").all()).toEqual([]);
    expect(preparedOnOlder()).toBe(before + 2);
  });

  test('one that no SQLite reads is refused by the real database, in its words', () => {
    expect(() => db.query('SELECT nothing_here FROM items')).toThrow(/^no such column: nothing_here$/u);
  });

  test('a table of ours that is named like a helper of the search table is known there', () => {
    db.run('CREATE TABLE words_state (name TEXT PRIMARY KEY, value TEXT)');
    expect(db.query("SELECT value FROM words_state WHERE name = 'a'").all()).toEqual([]);
  });
});
