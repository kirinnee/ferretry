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

// An existing board.sqlite holds a prefix of this list and builds only the CREATEs appended after it (a CREATE INDEX over a big
// table is built one statement at a time after open). Train 6d's `tasks_work_assignee` is the last statement of the released list;
// Perf B's `tasks_closed_count` comes after it, Asks' `tasks_topic_ask` after that, the later features (E20b, E3') after that, and nothing is ever inserted before any.
test('the released list ends at the work-assignee index, Asks’ topic index is appended after it and later features come after both', () => {
  const at = (needle: string) => BOARD_DB_SCHEMA.findIndex(statement => statement.includes(needle));
  expect(at('CREATE INDEX tasks_work_assignee')).toBeGreaterThan(-1);
  expect(at('CREATE INDEX tasks_closed_count')).toBe(at('CREATE INDEX tasks_work_assignee') + 1);
  expect(at('CREATE INDEX tasks_topic_ask')).toBe(at('CREATE INDEX tasks_closed_count') + 1);
  // Later features append after them (E20b card_events_at): the two released statements stay in order and nothing before them moved.
  expect(at('CREATE INDEX card_events_at')).toBeGreaterThan(at('CREATE INDEX tasks_topic_ask'));
  expect(at('CREATE TABLE work_spec_versions')).toBeGreaterThan(at('CREATE INDEX tasks_topic_ask'));
  for (const statement of BOARD_DB_SCHEMA.slice(at('CREATE INDEX tasks_work_assignee')))
    expect(statement.trimStart()).toMatch(/^CREATE\s+(TABLE|(UNIQUE\s+)?INDEX|VIEW|TRIGGER)\b/i);
});
