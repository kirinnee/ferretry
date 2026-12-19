import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { ASKS_SCHEMA } from '../../../../daemon/lib/store/schema.ts';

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

/** The statements the last release built (everything before Work wiring E7a): any file on disk holds one of these prefixes or more. */
const RELEASED = 17;

test('every statement appended after the last release is one CREATE, the only kind the kernel builds on an existing file', () => {
  // The worker-db opener builds an existing file's appended tail one statement at a time and refuses anything but a CREATE TABLE /
  // INDEX / VIEW / TRIGGER (an ALTER needs a format step), so an ALTER here would leave every asks.sqlite on disk unopened.
  for (const statement of ASKS_SCHEMA.slice(RELEASED))
    expect(statement.trimStart()).toMatch(/^CREATE\s+(TABLE|(UNIQUE\s+)?INDEX|VIEW|TRIGGER)\b/i);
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
