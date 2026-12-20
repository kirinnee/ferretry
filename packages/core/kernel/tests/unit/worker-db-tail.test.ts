/**
 * CORE-78: an APPENDED schema tail (a `CREATE INDEX` over a big table) is never built inside the open deadline. `openSchema`
 * runs only the head (a format step's ADD COLUMNs); each appended CREATE is its own `tail` call, in its own transaction
 * with the hash that holds once it has run, and every other call answers `upgrading` (no percent) until the last one.
 */
import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { type SqliteHandle, type SqliteStep } from '../../contract/index.ts';
import { answerRequest } from '../../worker-db/answer.ts';
import { dbFailureResponse } from '../../worker-db/once.ts';
import { installSchema, openSchema, runTailStep, schemaHash, tailPending, upgradeBatch } from '../../worker-db/ops.ts';
import type { UpgradeRun } from '../../worker-db/ops.ts';
import type { WireRequest } from '../../worker-db/protocol.ts';

function memory(): SqliteHandle {
  const database = new Database(':memory:');
  return {
    query: <Row>(sql: string, params: readonly unknown[] = []) =>
      database.query(sql).all(...(params as never[])) as Row[],
    run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
    transaction: fn => database.transaction(fn)(),
    close: () => database.close(),
  };
}

const CARDS = 'CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT NOT NULL)';
const BY_TITLE = 'CREATE INDEX cards_title ON cards (title)';
const BY_ID_DESC = 'CREATE INDEX cards_id_desc ON cards (id DESC)';
const NOTES = 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)';
const hashOf = (db: SqliteHandle): string | undefined =>
  db.query<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_hash'")[0]?.value;
const objects = (db: SqliteHandle): string[] =>
  db
    .query<{ name: string }>("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
    .map(row => row.name);
const wire = (op: WireRequest['op']): WireRequest =>
  ({ op, id: 1, at: 0, startedAt: 0, deadlineMs: Number.MAX_SAFE_INTEGER }) as WireRequest;

/** A file the previous release built from [CARDS], holding a row. */
function built(): SqliteHandle {
  const db = memory();
  installSchema(db, [CARDS]);
  db.run("INSERT INTO cards (id, title) VALUES (1, 'kept')");
  return db;
}

describe('openSchema defers an appended tail (CORE-78)', () => {
  test('open builds nothing of it: the index is absent, the hash is still the old prefix, the statements are listed', () => {
    const db = built();
    const { run, tail } = openSchema(db, [CARDS, BY_TITLE, BY_ID_DESC], 'f');
    expect(run).toBeUndefined();
    expect(objects(db)).not.toContain('cards_title');
    expect(hashOf(db)).toBe(schemaHash([CARDS]));
    expect(tail.steps.map(step => step.sql)).toEqual([BY_TITLE, BY_ID_DESC]);
    expect(tail.steps.map(step => step.hash)).toEqual([
      schemaHash([CARDS, BY_TITLE]),
      schemaHash([CARDS, BY_TITLE, BY_ID_DESC]),
    ]);
    expect(tailPending(tail)).toBe(true);
  });

  test('each tail call builds ONE statement and moves the hash with it; the last says done', () => {
    const db = built();
    const { tail } = openSchema(db, [CARDS, BY_TITLE, BY_ID_DESC], 'f');
    expect(runTailStep(db, tail)).toEqual({ done: false, remaining: 1 });
    expect(objects(db)).toContain('cards_title');
    expect(objects(db)).not.toContain('cards_id_desc');
    expect(hashOf(db)).toBe(schemaHash([CARDS, BY_TITLE]));
    expect(runTailStep(db, tail)).toEqual({ done: true, remaining: 0 });
    expect(hashOf(db)).toBe(schemaHash([CARDS, BY_TITLE, BY_ID_DESC]));
    expect(tailPending(tail)).toBe(false);
    expect(runTailStep(db, tail)).toEqual({ done: true, remaining: 0 }); // nothing more: a repeat is harmless
    expect(runTailStep(db, undefined)).toEqual({ done: true, remaining: 0 });
    expect(db.query('SELECT title FROM cards')).toEqual([{ title: 'kept' }]); // the rows are untouched
  });

  test('a reopen after a partial build derives exactly the statements left, never "already exists" (exactly once)', () => {
    const db = built();
    const first = openSchema(db, [CARDS, BY_TITLE, BY_ID_DESC], 'f');
    runTailStep(db, first.tail); // the worker was killed after this one
    const again = openSchema(db, [CARDS, BY_TITLE, BY_ID_DESC], 'f');
    expect(again.tail.steps.map(step => step.sql)).toEqual([BY_ID_DESC]);
    runTailStep(db, again.tail);
    expect(openSchema(db, [CARDS, BY_TITLE, BY_ID_DESC], 'f').tail.steps).toEqual([]);
    expect(objects(db).filter(name => name.startsWith('cards_'))).toEqual(['cards_id_desc', 'cards_title']);
  });

  test('a statement that throws leaves what is built recorded, marks the run failed, and every call then says damaged', () => {
    const db = built();
    const { tail } = openSchema(db, [CARDS, NOTES, 'CREATE INDEX broken ON nowhere (x)'], 'f.sqlite');
    runTailStep(db, tail);
    expect(() => runTailStep(db, tail)).toThrow();
    expect(tail.failed).toBeDefined();
    expect(hashOf(db)).toBe(schemaHash([CARDS, NOTES]));
    const answer = answerRequest(db, wire('read'), 0, undefined, tail);
    expect(answer).toMatchObject({ ok: false, failure: { kind: 'damaged', damage: { file: 'f.sqlite' } } });
    expect(JSON.stringify(answer)).toContain('building the schema stopped');
  });

  test('a fresh, empty file still builds its WHOLE schema at open, in one transaction, with no tail (the index too)', () => {
    const db = memory();
    let transactions = 0;
    const counted: SqliteHandle = { ...db, transaction: fn => (transactions++, db.transaction(fn)) };
    const { run, tail } = openSchema(counted, [CARDS, BY_TITLE, NOTES], 'f');
    expect(run).toBeUndefined();
    expect(tail.steps).toEqual([]);
    expect(transactions).toBe(1);
    expect(objects(db)).toEqual(expect.arrayContaining(['cards', 'cards_title', 'notes']));
    expect(hashOf(db)).toBe(schemaHash([CARDS, BY_TITLE, NOTES]));
  });
});

describe('every call but `tail` answers upgrading, with no percent, while the tail builds', () => {
  test('read, mutate and `upgrade` are refused until the last statement; `tail` runs; then calls pass', () => {
    const db = built();
    const { tail } = openSchema(db, [CARDS, BY_TITLE], 'f');
    for (const op of ['read', 'mutate', 'claim', 'sweep', 'upgrade'] as const) {
      const answer = answerRequest(db, wire(op), 0, undefined, tail);
      expect(answer).toEqual({ kind: 'answer', id: 1, ok: false, failure: { kind: 'upgrading' } });
    }
    expect(answerRequest(db, wire('tail'), 0, undefined, tail)).toEqual({
      kind: 'answer',
      id: 1,
      ok: true,
      value: { done: true, remaining: 0 },
    });
    const read = answerRequest(
      db,
      { ...wire('read'), sql: 'SELECT 1 AS one', params: [], shape: 'point' } as WireRequest,
      0,
      undefined,
      tail,
    );
    expect(read).toMatchObject({ ok: true, value: [{ one: 1 }] });
  });

  test('with no tail at all a `tail` call is an immediate done', () => {
    expect(answerRequest(built(), wire('tail'), 0)).toMatchObject({ ok: true, value: { done: true, remaining: 0 } });
  });

  test('the tail goes first: a backfill is held until it is built, then runs', () => {
    const { db, run, tail } = stepped([BY_TITLE]);
    expect(answerRequest(db, wire('upgrade'), 0, run, tail)).toMatchObject({
      ok: false,
      failure: { kind: 'upgrading' },
    });
    runTailStep(db, tail);
    expect(answerRequest(db, wire('read'), 0, run, tail)).toMatchObject({
      ok: false,
      failure: { kind: 'upgrading', percent: expect.any(Number) },
    }); // now the backfill's own percent
    while (!upgradeBatch(db, run).done);
    expect(answerRequest(db, wire('upgrade'), 0, run, tail)).toMatchObject({ ok: true });
  });

  test('a pending backfill does not refuse `tail`: the tail runs first, then the backfill (a step with an appended CREATE does not deadlock)', () => {
    const { db, run, tail } = stepped([BY_TITLE]);
    expect(run.active).toBe(true);
    expect(answerRequest(db, wire('tail'), 0, run, tail)).toEqual({
      kind: 'answer',
      id: 1,
      ok: true,
      value: { done: true, remaining: 0 },
    });
    expect(objects(db)).toContain('cards_title');
    expect(answerRequest(db, wire('read'), 0, run, tail)).toMatchObject({ failure: { kind: 'upgrading' } });
    expect(answerRequest(db, wire('upgrade'), 0, run, tail)).toMatchObject({ ok: true }); // the backfill is now allowed
  });

  test('the sentence says "being upgraded" and names a percent only when there is one', () => {
    const none = dbFailureResponse({ kind: 'upgrading' }, 'GET /x');
    const some = dbFailureResponse({ kind: 'upgrading', percent: 42 }, 'GET /x');
    expect(JSON.stringify(none)).toContain('being upgraded; nothing ran');
    expect(JSON.stringify(none)).not.toContain('%');
    expect(JSON.stringify(some)).toContain('(42%)');
  });
});

const COLUMN = 'ALTER TABLE cards ADD COLUMN done INTEGER';
const BACKFILL =
  'UPDATE cards SET done = 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid';

/** A file at format 1 with 5 rows, opened under a step that adds a column, a backfill and these appended statements. */
function stepped(appended: readonly string[], backfill = true) {
  const db = memory();
  installSchema(db, [CARDS]);
  db.run('PRAGMA user_version = 1');
  for (let id = 1; id <= 5; id++) db.run('INSERT INTO cards (id, title) VALUES (?, ?)', [id, `t${id}`]);
  const step: SqliteStep = {
    from: 1,
    add: [COLUMN, ...appended],
    ...(backfill ? { backfill: { sql: BACKFILL, batch: 2 } } : {}),
  };
  const opened = openSchema(db, [CARDS], 'f', step);
  return { db, step, run: opened.run as UpgradeRun, tail: opened.tail };
}

describe('a format step and an appended CREATE together', () => {
  test('open runs the columns and the cursor row only; the index waits in the tail', () => {
    const { db, tail } = stepped([BY_TITLE]);
    expect(db.query<{ name: string }>('PRAGMA table_info(cards)').map(c => c.name)).toContain('done');
    expect(objects(db)).not.toContain('cards_title');
    expect(db.query<{ value: unknown }>("SELECT value FROM meta WHERE key = 'upgrade_cursor'")[0]?.value).toBe(0);
    expect(hashOf(db)).toBe(schemaHash([CARDS, COLUMN]));
    expect(tail.steps.map(step => step.hash)).toEqual([schemaHash([CARDS, COLUMN, BY_TITLE])]);
  });

  test('with no backfill the format is written at open and only the index is left', () => {
    const { db, tail } = stepped([BY_TITLE], false);
    expect(db.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version).toBe(2);
    expect(tail.steps).toHaveLength(1);
    runTailStep(db, tail);
    expect(objects(db)).toContain('cards_title');
  });

  test('a CREATE before the last ADD COLUMN runs at open, in the head (as before CORE-78): a file that skipped the release that appended it still opens', () => {
    // Release N appended BY_TITLE to the plugin list; release N+1 adds a format step. A file last opened by N - 1 skipped N.
    const skipped = memory();
    installSchema(skipped, [CARDS]);
    skipped.run('PRAGMA user_version = 1');
    const step: SqliteStep = { from: 1, add: [COLUMN] };
    const opened = openSchema(skipped, [CARDS, BY_TITLE], 'f.sqlite', step);
    expect(opened.tail.steps).toEqual([]); // nothing deferred: the CREATE already ran with the head
    expect(objects(skipped)).toContain('cards_title');
    expect(skipped.query<{ name: string }>('PRAGMA table_info(cards)').map(c => c.name)).toContain('done');
    expect(hashOf(skipped)).toBe(schemaHash([CARDS, BY_TITLE, COLUMN]));
    expect(skipped.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version).toBe(2);
    // The file that WAS opened by N has the CREATE already and only runs the column.
    const current = memory();
    installSchema(current, [CARDS, BY_TITLE]);
    current.run('PRAGMA user_version = 1');
    openSchema(current, [CARDS, BY_TITLE], 'f.sqlite', step);
    expect(hashOf(current)).toBe(hashOf(skipped));
  });

  test('...and with a backfill the same file opens: the early CREATE builds in the head, only CREATEs after the last ADD COLUMN are deferred', () => {
    const db = memory();
    installSchema(db, [CARDS]);
    db.run('PRAGMA user_version = 1');
    db.run("INSERT INTO cards (id, title) VALUES (1, 'a')");
    const step: SqliteStep = { from: 1, add: [COLUMN, BY_ID_DESC], backfill: { sql: BACKFILL, batch: 2 } };
    const opened = openSchema(db, [CARDS, BY_TITLE], 'f', step);
    expect(objects(db)).toContain('cards_title');
    expect(objects(db)).not.toContain('cards_id_desc');
    expect(opened.run?.active).toBe(true);
    expect(opened.tail.steps.map(s => s.sql)).toEqual([BY_ID_DESC]);
  });

  test('a resumed file (cursor row present) builds an index appended since, then goes on', () => {
    const { db, step } = stepped([]);
    const next: SqliteStep = { ...step, add: [COLUMN, BY_TITLE] };
    const resumed = openSchema(db, [CARDS], 'f', next);
    expect(resumed.run?.active).toBe(true);
    expect(resumed.tail.steps).toHaveLength(1);
  });
});

/** The two shapes the shipped stores append: the asks index (a multi-line fts5 CREATE, then a trigger whose body holds `;`). */
const FTS = `CREATE VIRTUAL TABLE cards_fts USING fts5(
     title, body UNINDEXED,
     tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`;
const FTS_OUT =
  'CREATE TRIGGER cards_fts_out AFTER DELETE ON cards BEGIN DELETE FROM cards_fts WHERE rowid = old.id; END';

describe('an appended full-text table is an additive CREATE (the asks_fts / tasks_fts open bug)', () => {
  test('a file built before the index gains the fts5 table and its trigger, the hash follows, the rows are untouched', () => {
    const db = built();
    const { tail } = openSchema(db, [CARDS, FTS, FTS_OUT], 'f');
    expect(tail.steps.map(step => step.sql)).toEqual([FTS, FTS_OUT]);
    while (tailPending(tail)) runTailStep(db, tail);
    expect(objects(db)).toEqual(expect.arrayContaining(['cards_fts', 'cards_fts_out']));
    expect(hashOf(db)).toBe(schemaHash([CARDS, FTS, FTS_OUT]));
    db.run("INSERT INTO cards_fts (rowid, title) VALUES (1, 'kept')");
    expect(db.query('SELECT rowid FROM cards_fts WHERE cards_fts MATCH ?', ['kep*'])).toEqual([{ rowid: 1 }]);
    db.run('DELETE FROM cards WHERE id = 1');
    expect(db.query('SELECT rowid FROM cards_fts')).toEqual([]); // the trigger after it works too
    expect(installSchema(db, [CARDS, FTS, FTS_OUT], 'f')).toBeUndefined(); // reopening is a no-op
  });

  test('a quoted table name and any case of the keywords are accepted', () => {
    const db = built();
    installSchema(db, [CARDS, 'create virtual table "cards fts" using FTS5(title)'], 'f');
    expect(objects(db)).toContain('cards fts');
  });

  test.each([
    ['another module', 'CREATE VIRTUAL TABLE cards_r USING rtree(id, a, b)'],
    ['the fts5vocab module', 'CREATE VIRTUAL TABLE cards_v USING fts5vocab(cards_fts, row)'],
    ['a second statement', `${FTS}; DROP TABLE cards`],
    ['a comment', `${FTS} -- and then some`],
    ['a block comment', 'CREATE VIRTUAL TABLE cards_c USING fts5(title /* x */)'],
    ['a temp virtual table', 'CREATE VIRTUAL TABLE temp.cards_t USING fts5(title)'],
    ['a plain ALTER', 'ALTER TABLE cards ADD COLUMN extra TEXT'],
    ['a DROP', 'DROP TABLE cards'],
  ])('%s is still refused by sentence, nothing runs, the file is untouched', (_name, statement) => {
    const db = built();
    const before = objects(db);
    let message = '';
    try {
      installSchema(db, [CARDS, statement], 'f');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('refused');
    expect(objects(db)).toEqual(before);
    expect(hashOf(db)).toBe(schemaHash([CARDS]));
    expect(db.query('SELECT title FROM cards')).toEqual([{ title: 'kept' }]);
  });
});
