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

// The order the list is in today: Train 6d's `tasks_work_assignee` follows the earlier task indexes, Perf B's `tasks_closed_count` comes
// after it, Asks' `tasks_topic_ask` after that, and the later features (E20b, E3') after that. (5.0 keeps no migrations, so this pins the
// current order only; a file built from another list is refused as damaged.)
test('the task indexes, then the work-assignee index, Asks’ topic index and the later features come in that order', () => {
  const at = (needle: string) => BOARD_DB_SCHEMA.findIndex(statement => statement.includes(needle));
  expect(at('CREATE INDEX tasks_work_assignee')).toBeGreaterThan(at('CREATE INDEX tasks_topic '));
  expect(at('CREATE INDEX tasks_closed_count')).toBe(at('CREATE INDEX tasks_work_assignee') + 1);
  expect(at('CREATE INDEX tasks_topic_ask')).toBe(at('CREATE INDEX tasks_closed_count') + 1);
  // Later features append after them (E20b card_events_at): the two released statements stay in order and nothing before them moved.
  expect(at('CREATE INDEX card_events_at')).toBeGreaterThan(at('CREATE INDEX tasks_topic_ask'));
  expect(at('CREATE TABLE work_spec_versions')).toBeGreaterThan(at('CREATE INDEX tasks_topic_ask'));
  for (const statement of BOARD_DB_SCHEMA.slice(at('CREATE INDEX tasks_work_assignee')))
    expect(statement.trimStart()).toMatch(
      /^(CREATE\s+(TABLE|(UNIQUE\s+)?INDEX|VIEW|TRIGGER)|ALTER\s+TABLE\s+\w+\s+ADD\s+COLUMN)\b/i,
    );
});
