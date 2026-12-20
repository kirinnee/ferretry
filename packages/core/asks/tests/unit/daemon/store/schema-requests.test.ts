import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { ASKS_SCHEMA } from '../../../../daemon/lib/store/schema.ts';

const REQUESTS = ASKS_SCHEMA.findIndex(statement => statement.includes('CREATE TABLE ask_requests'));

test('the Request fields are a table of their own: everything from it on is a CREATE, never an ALTER of a released table', () => {
  expect(REQUESTS).toBeGreaterThan(0);
  for (const statement of ASKS_SCHEMA.slice(REQUESTS)) expect(statement).toMatch(/^\s*CREATE (TABLE|INDEX|TRIGGER) /u);
  // An existing file is opened by applying only the statements it lacks: the tail alone builds on a file that has the released prefix.
  const db = new Database(':memory:');
  try {
    for (const statement of ASKS_SCHEMA.slice(0, REQUESTS)) db.run(statement);
    for (const statement of ASKS_SCHEMA.slice(REQUESTS)) db.run(statement);
    const columns = db
      .query<{ name: string }, []>("SELECT name FROM pragma_table_info('ask_requests')")
      .all()
      .map(row => row.name);
    expect(columns).toEqual([
      'ask_id',
      'request_json',
      'place',
      'expires_at',
      'expired_at',
      'problem_key',
      'pushed_at',
    ]);
    const objects = db
      .query<{ name: string }, []>("SELECT name FROM pragma_table_info('ask_objects')")
      .all()
      .map(row => row.name);
    for (const column of ['request_json', 'place', 'expires_at', 'expired_at', 'problem_key', 'pushed_at'])
      expect(objects).not.toContain(column);
  } finally {
    db.close();
  }
});
