import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';

// The schema is read only inside the board's database worker, which the coverage of the main thread never sees: this
// loads the list itself, so the file is measured, and proves every statement is valid SQL in the order it is run.
test('the board schema is a list of statements that build the board tables in an empty file', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of BOARD_DB_SCHEMA) db.run(statement);
    const names = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map(row => row.name);
    expect(names).toEqual(expect.arrayContaining(['tasks', 'card_events', 'card_links']));
  } finally {
    db.close();
  }
});
