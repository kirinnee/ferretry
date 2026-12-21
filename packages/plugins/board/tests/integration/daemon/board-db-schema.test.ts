import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import { DROPPED_LANES_SQL, SNOOZED_LANES_SQL } from '../../../daemon/adapters/store/snoozed-lanes.ts';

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

// The snoozed and dropped indexes are the last two statements and need no backfill: a card stored before them is indexed when
// it is created, and each read names its index and nothing else.
const INDEX_TAIL = 2;
test('the snoozed index holds only a snoozed public live card, built over cards stored before it', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of BOARD_DB_SCHEMA.slice(0, -INDEX_TAIL)) db.run(statement);
    const insert = db.prepare(
      `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped,
         title, summary, created_at, updated_at, closed_at, archived_at, version, body)
       VALUES (?, ?, ?, ?, ?, 0, ?, 'lead', NULL, 'lead', NULL, ?, 't', '', 'a', 'a', NULL, ?, 1, ?)`,
    );
    const snoozed = (lane: string, extra: object = {}) =>
      JSON.stringify({ snoozed: { laneId: lane, until: '2099-01-01T00:00:00.000Z' }, ...extra });
    const row = (
      id: string,
      o: {
        category?: string | null;
        visibility?: string;
        dropped?: number;
        archived?: string | null;
        body: string;
        lane?: string;
      },
    ) =>
      insert.run(
        id,
        id,
        'p',
        o.category === undefined ? 'active' : o.category,
        o.lane ?? 'implement',
        o.visibility ?? 'public',
        o.dropped ?? 0,
        o.archived ?? null,
        o.body,
      );
    row('kept', { body: snoozed('implement') });
    row('kept-uncategorised', { category: null, body: snoozed('implement') });
    row('other-lane', { body: snoozed('review') });
    row('plain', { body: '{}' });
    // A damaged row (not JSON) is stored, quarantined by the board, and never indexed: its insert must not throw.
    row('damaged', { body: '{ this is not a card' });
    row('closed', { category: 'closed', body: snoozed('implement') });
    row('private', { visibility: 'private', body: snoozed('implement') });
    row('dropped', { dropped: 1, body: snoozed('implement') });
    row('archived', { archived: '2026-12-01', body: snoozed('implement') });
    row('work', { body: snoozed('implement', { work: { kind: 'make' } }) });
    for (const statement of BOARD_DB_SCHEMA.slice(-INDEX_TAIL)) db.run(statement);

    const found = db.query<{ lane: string; until: string }, [string]>(SNOOZED_LANES_SQL).all('p');
    const plan = db.query<{ detail: string }, [string]>(`EXPLAIN QUERY PLAN ${SNOOZED_LANES_SQL}`).all('p');

    expect(found).toEqual([
      { lane: 'implement', until: '2099-01-01T00:00:00.000Z' },
      { lane: 'implement', until: '2099-01-01T00:00:00.000Z' },
    ]);
    expect(plan.map(step => step.detail).join('\n')).toContain('COVERING INDEX tasks_snoozed');
  } finally {
    db.close();
  }
});

test('the dropped index holds only a dropped public live card, per stored lane, and its read is covering', () => {
  const db = new Database(':memory:');
  try {
    for (const statement of BOARD_DB_SCHEMA.slice(0, -INDEX_TAIL)) db.run(statement);
    const insert = db.prepare(
      `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped,
         title, summary, created_at, updated_at, closed_at, archived_at, version, body)
       VALUES (?, ?, 'p', ?, ?, 0, ?, 'lead', NULL, 'lead', NULL, ?, 't', '', 'a', 'a', NULL, ?, 1, '{}')`,
    );
    const row = (
      id: string,
      lane: string,
      o: { category?: string; visibility?: string; dropped?: number; archived?: string | null } = {},
    ) => insert.run(id, id, o.category ?? 'active', lane, o.visibility ?? 'public', o.dropped ?? 1, o.archived ?? null);
    row('a', 'implement');
    row('b', 'implement');
    row('closed-lane', 'closed', { category: 'closed' });
    row('work-lane', 'doing');
    row('open', 'implement', { dropped: 0 });
    row('private', 'implement', { visibility: 'private' });
    row('archived', 'implement', { archived: '2026-12-01' });
    for (const statement of BOARD_DB_SCHEMA.slice(-INDEX_TAIL)) db.run(statement);

    const found = db.query<{ lane: string; n: number }, [string]>(DROPPED_LANES_SQL).all('p');
    const plan = db.query<{ detail: string }, [string]>(`EXPLAIN QUERY PLAN ${DROPPED_LANES_SQL}`).all('p');

    expect(found).toEqual([
      { lane: 'closed', n: 1 },
      { lane: 'doing', n: 1 },
      { lane: 'implement', n: 2 },
    ]);
    expect(plan.map(step => step.detail).join('\n')).toContain('COVERING INDEX tasks_dropped');
  } finally {
    db.close();
  }
});

// An existing board.sqlite holds a prefix of this list and builds only the CREATEs appended after it (a CREATE INDEX over a big
// table is built one statement at a time after open). Train 6d's `tasks_work_assignee` is the last statement of the released list;
// Perf B's `tasks_closed_count` comes after it, Asks' `tasks_topic_ask` after that, the later features (E20b, E3', E6h-v2) after that, and nothing is ever inserted before any. A later feature may also add a column (E6h-v2's `tasks.intent`).
test('the released list ends at the work-assignee index, Asks’ topic index is appended after it and later features come after both', () => {
  const at = (needle: string) => BOARD_DB_SCHEMA.findIndex(statement => statement.includes(needle));
  expect(at('CREATE INDEX tasks_work_assignee')).toBeGreaterThan(at('CREATE INDEX tasks_dropped'));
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
