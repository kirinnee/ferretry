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
