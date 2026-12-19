import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { defineState, type SqliteHandle, type SqliteStep } from '../../contract/index.ts';
import { checkSqlite, nodeSqliteFiles, openSqlite } from '../../host/state/sqlite-store.ts';
import { StoreDamagedError } from '../../host/state/errors.ts';
import { answerRequest } from '../../worker-db/answer.ts';
import { installSchema, schemaHash, type UpgradeRun, upgradeBatch } from '../../worker-db/ops.ts';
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

const PLUGIN = ['CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT NOT NULL)'];
const BACKFILL =
  'UPDATE cards SET done = 1, touched = touched + 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid';
const step = (over: Partial<SqliteStep> = {}): SqliteStep => ({
  from: 1,
  add: ['ALTER TABLE cards ADD COLUMN done INTEGER', 'ALTER TABLE cards ADD COLUMN touched INTEGER NOT NULL DEFAULT 0'],
  backfill: { sql: BACKFILL, batch: 3 },
  ...over,
});

/** A file the previous release built: plugin schema, format 1, `rows` cards. */
function atFormat1(rows: number): SqliteHandle {
  const db = memory();
  installSchema(db, PLUGIN);
  db.run('PRAGMA user_version = 1');
  for (let id = 1; id <= rows; id++) db.run('INSERT INTO cards (id, title) VALUES (?, ?)', [id, `t${id}`]);
  return db;
}

const versionOf = (db: SqliteHandle) => db.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version;
const columns = (db: SqliteHandle) => db.query<{ name: string }>('PRAGMA table_info(cards)').map(c => c.name);
const meta = (db: SqliteHandle, key: string) =>
  db.query<{ value: unknown }>('SELECT value FROM meta WHERE key = ?', [key])[0]?.value;
const touched = (db: SqliteHandle) => db.query<{ touched: number }>('SELECT touched FROM cards').map(r => r.touched);
const finish = (db: SqliteHandle, run: UpgradeRun): number => {
  let batches = 0;
  while (!upgradeBatch(db, run).done) batches++;
  return batches;
};
const refused = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('a format step on a worker-db file', () => {
  test('ADD COLUMN and the cursor row are one transaction; the format and hash are written last', () => {
    const db = atFormat1(10);
    const run = installSchema(db, PLUGIN, 'f', step());
    expect(run?.active).toBe(true);
    expect(columns(db)).toEqual(['id', 'title', 'done', 'touched']);
    expect(meta(db, 'upgrade_cursor')).toBe(0);
    expect(versionOf(db)).toBe(1);
    expect(meta(db, 'schema_hash')).toBe(schemaHash([...PLUGIN, ...step().add])); // with the cursor row; the format waits
    const batches = finish(db, run as UpgradeRun);
    expect(batches).toBe(4); // 10 rows in batches of 3
    expect(versionOf(db)).toBe(2);
    expect(meta(db, 'schema_hash')).toBe(schemaHash([...PLUGIN, ...step().add]));
    expect(meta(db, 'upgrade_cursor')).toBeUndefined();
    expect(touched(db)).toEqual(Array(10).fill(1));
  });

  test('an upgraded file and a file built fresh end with the same columns and the same hash', () => {
    const upgraded = atFormat1(5);
    finish(upgraded, installSchema(upgraded, PLUGIN, 'f', step()) as UpgradeRun);
    const fresh = memory();
    installSchema(fresh, PLUGIN, 'f', step());
    expect(columns(fresh)).toEqual(columns(upgraded));
    expect(meta(fresh, 'schema_hash')).toBe(meta(upgraded, 'schema_hash'));
  });

  test('a step with no backfill finishes in the opening transaction', () => {
    const db = atFormat1(4);
    const run = installSchema(db, PLUGIN, 'f', step({ backfill: undefined }));
    expect(run).toBeUndefined();
    expect(versionOf(db)).toBe(2);
    expect(columns(db)).toEqual(['id', 'title', 'done', 'touched']);
    expect(meta(db, 'upgrade_cursor')).toBeUndefined();
    expect(installSchema(db, PLUGIN, 'f', step({ backfill: undefined }))).toBeUndefined(); // reopen: nothing to do
  });

  test('a restart between batches resumes from the cursor row: every row is updated exactly once', () => {
    const db = atFormat1(20);
    const first = installSchema(db, PLUGIN, 'f', step()) as UpgradeRun;
    upgradeBatch(db, first);
    upgradeBatch(db, first);
    expect(meta(db, 'upgrade_cursor')).toBe(6);
    // The worker was killed: a new one opens the same file.
    const again = installSchema(db, PLUGIN, 'f', step());
    expect(again?.active).toBe(true);
    expect(versionOf(db)).toBe(1);
    finish(db, again as UpgradeRun);
    expect(touched(db)).toEqual(Array(20).fill(1));
    expect(versionOf(db)).toBe(2);
    expect(installSchema(db, PLUGIN, 'f', step())).toBeUndefined();
  });

  test('ADD COLUMN is all or none: a statement that fails undoes the ones before it', () => {
    const db = atFormat1(3);
    const message = refused(() =>
      installSchema(
        db,
        PLUGIN,
        'f',
        step({
          add: ['ALTER TABLE cards ADD COLUMN a INTEGER', 'ALTER TABLE cards ADD COLUMN title TEXT'],
          backfill: undefined,
        }),
      ),
    );
    expect(message).toMatch(/duplicate column/iu);
    expect(columns(db)).toEqual(['id', 'title']);
    expect(meta(db, 'upgrade_cursor')).toBeUndefined();
    expect(versionOf(db)).toBe(1);
    expect(meta(db, 'schema_hash')).toBe(schemaHash(PLUGIN));
  });

  test.each([
    ['DROP COLUMN', 'ALTER TABLE cards DROP COLUMN title'],
    ['RENAME COLUMN', 'ALTER TABLE cards RENAME COLUMN title TO name'],
    ['RENAME TO', 'ALTER TABLE cards RENAME TO cards2'],
    ['a CREATE', 'CREATE TABLE extra (a INTEGER)'],
    ['a write', "UPDATE cards SET title = ''"],
    ['CHECK', 'ALTER TABLE cards ADD COLUMN n INTEGER CHECK (n > 0)'],
    ['GENERATED', 'ALTER TABLE cards ADD COLUMN n INTEGER GENERATED ALWAYS AS (id + 1) VIRTUAL'],
    ['REFERENCES', 'ALTER TABLE cards ADD COLUMN n INTEGER REFERENCES cards (id)'],
    ['NOT NULL without DEFAULT', 'ALTER TABLE cards ADD COLUMN n INTEGER NOT NULL'],
  ])('%s in `add` is refused by sentence and nothing runs', (_name, statement) => {
    const db = atFormat1(3);
    expect(refused(() => installSchema(db, PLUGIN, 'f', step({ add: [statement] })))).toContain('refused');
    expect(columns(db)).toEqual(['id', 'title']);
    expect(meta(db, 'upgrade_cursor')).toBeUndefined();
    expect(versionOf(db)).toBe(1);
  });

  test.each([
    [
      'no rowid cursor',
      'UPDATE cards SET done = 1 WHERE rowid IN (SELECT rowid FROM cards WHERE done IS NULL LIMIT ?) AND ? > 0 RETURNING rowid',
    ],
    ['no LIMIT', 'UPDATE cards SET done = 1 WHERE rowid > ? AND done IS NULL AND ? > 0 RETURNING rowid'],
    [
      'no IS NULL guard',
      'UPDATE cards SET done = 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? LIMIT ?) RETURNING rowid',
    ],
    [
      'no RETURNING',
      'UPDATE cards SET done = 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL LIMIT ?)',
    ],
    ['two statements', `${BACKFILL}; DELETE FROM cards`],
    ['not an UPDATE', 'DELETE FROM cards WHERE rowid > ? AND done IS NULL LIMIT ? RETURNING rowid'],
  ])('a backfill with %s is refused', (_name, sql) => {
    const db = atFormat1(3);
    expect(refused(() => installSchema(db, PLUGIN, 'f', step({ backfill: { sql, batch: 3 } })))).toContain('refused');
    expect(columns(db)).toEqual(['id', 'title']);
  });

  test('a backfill that does not run rolls the whole opening back', () => {
    const db = atFormat1(3);
    const bad = BACKFILL.replaceAll('done', 'nosuch');
    expect(refused(() => installSchema(db, PLUGIN, 'f', step({ backfill: { sql: bad, batch: 3 } })))).toContain(
      'nosuch',
    );
    expect(columns(db)).toEqual(['id', 'title']);
    expect(meta(db, 'upgrade_cursor')).toBeUndefined();
  });

  test('an edited plugin statement is still damaged, step or not', () => {
    const db = atFormat1(3);
    expect(() => installSchema(db, ['CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT)'], 'f', step())).toThrow(
      StoreDamagedError,
    );
  });

  test('the next bump: the old `add` joins the plugin list and a file at N upgrades to N+1', () => {
    const db = atFormat1(6);
    finish(db, installSchema(db, PLUGIN, 'f', step()) as UpgradeRun);
    const next = [...PLUGIN, ...step().add]; // the author moves the old `add` into the list
    const second: SqliteStep = {
      from: 2,
      add: ['ALTER TABLE cards ADD COLUMN note TEXT'],
    };
    expect(installSchema(db, next, 'f', second)).toBeUndefined();
    expect(columns(db)).toEqual(['id', 'title', 'done', 'touched', 'note']);
    expect(versionOf(db)).toBe(3);
  });

  test('a format step does not run on a file at another format', () => {
    const db = atFormat1(2);
    db.run('PRAGMA user_version = 5');
    expect(refused(() => installSchema(db, PLUGIN, 'f', step()))).toContain('refused');
    expect(columns(db)).toEqual(['id', 'title']);
  });
});

describe('while the backfill runs the store answers `upgrading`', () => {
  const request = (op: WireRequest['op'], id = 1): WireRequest =>
    ({
      id,
      at: 1,
      startedAt: 0,
      deadlineMs: 1e12,
      op,
      sql: 'SELECT 1',
      params: [],
      shape: 'point',
    }) as unknown as WireRequest;

  test('reads and writes get a percent, nothing is stored, and the same call works afterwards', () => {
    const db = atFormat1(10);
    const run = installSchema(db, PLUGIN, 'f', step()) as UpgradeRun;
    upgradeBatch(db, run); // rows 1-3
    const read = answerRequest(db, request('read'), 2, run);
    expect(read).toMatchObject({ ok: false, failure: { kind: 'upgrading', percent: 30 } });
    const write = answerRequest(
      db,
      {
        ...request('mutate'),
        mutation: {
          request: { caller: 'c', requestId: 'r', digest: 'd', result: '{}' },
          statements: [{ sql: 'INSERT INTO cards (id, title) VALUES (99, ?)', params: ['x'] }],
        },
      } as unknown as WireRequest,
      2,
      run,
    );
    expect(write).toMatchObject({ ok: false, failure: { kind: 'upgrading' } });
    expect(db.query('SELECT 1 FROM requests')).toHaveLength(0); // the request id was not consumed
    expect(db.query('SELECT 1 FROM cards WHERE id = 99')).toHaveLength(0);
    expect(answerRequest(db, request('upgrade'), 2, run)).toMatchObject({ ok: true, value: { done: false } });
    finish(db, run);
    expect(answerRequest(db, request('read'), 2, run)).toMatchObject({ ok: true });
  });

  test('an `upgrade` call with nothing to upgrade is done at once', () => {
    expect(answerRequest(memory(), request('upgrade'), 2)).toMatchObject({ ok: true, value: { done: true } });
  });
});

describe('the file opener, per role', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });
  const def = (format: number, upgrade?: SqliteStep) =>
    defineState({
      name: 'wdbu',
      path: 'wdbu.sqlite',
      store: 'sqlite',
      format,
      ...(upgrade === undefined ? {} : { upgrade }),
    });
  function fileAt(version: number): string {
    const home = mkdtempSync(`${tmpdir()}/fy-sqlite-up-`);
    homes.push(home);
    const path = `${home}/wdbu.sqlite`;
    const raw = new Database(path);
    raw.exec('CREATE TABLE t (a INTEGER)');
    raw.exec(`PRAGMA user_version = ${version}`);
    raw.close();
    return path;
  }
  const userVersion = (path: string): number => {
    const raw = new Database(path, { readonly: true });
    const v = (raw.query('PRAGMA user_version').get() as { user_version: number }).user_version;
    raw.close();
    return v;
  };
  const v2 = def(2, step());

  test('the worker opens a file at N-1 and leaves its format alone until the last transaction', () => {
    const path = fileAt(1);
    openSqlite(v2, path, 'wdbu', nodeSqliteFiles, 'worker').close();
    expect(userVersion(path)).toBe(1);
  });

  test("boot's check does not call a file at N-1 damaged when it has a step; the state port's own handle refuses it", () => {
    const path = fileAt(1);
    expect(checkSqlite(v2, path, 'wdbu', nodeSqliteFiles)).toBeUndefined();
    expect(() => openSqlite(v2, path, 'wdbu', nodeSqliteFiles)).toThrow(StoreDamagedError);
    // Nothing failed: the wrong opener is named as such, not as `upgrade_failed` (review item 5).
    try {
      openSqlite(v2, path, 'wdbu', nodeSqliteFiles);
    } catch (error) {
      const damage = (error as StoreDamagedError).damage;
      expect(damage.reason).toBe('lower_format');
      expect(damage.sentence).toContain("database's own worker");
    }
    expect(userVersion(path)).toBe(1);
  });

  test('a file two formats behind is damaged `too_old` and left untouched', () => {
    const v3 = def(3, { ...step(), from: 2 });
    const path = fileAt(1);
    expect(checkSqlite(v3, path, 'wdbu', nodeSqliteFiles)).toMatchObject({ reason: 'too_old' });
    expect(() => openSqlite(v3, path, 'wdbu', nodeSqliteFiles, 'worker')).toThrow(StoreDamagedError);
    expect(userVersion(path)).toBe(1);
  });

  test('a file at N-1 with NO step stays `lower_format`', () => {
    const path = fileAt(1);
    expect(checkSqlite(def(2), path, 'wdbu', nodeSqliteFiles)).toMatchObject({ reason: 'lower_format' });
  });
});

const tableNames = (db: SqliteHandle) =>
  db
    .query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map(r => r.name);
const count = (db: SqliteHandle, table: string) => db.query<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)[0]?.n;
const NOTES = 'CREATE TABLE notes (id INTEGER PRIMARY KEY)';

describe('a CREATE appended while a step is live (review item 1)', () => {
  test('a file already at N opens and gets the CREATE appended to the end of `add`', () => {
    const db = memory();
    installSchema(db, PLUGIN, 'f', step()); // fresh at N
    const later = step({ add: [...step().add, NOTES] });
    expect(installSchema(db, PLUGIN, 'f', later)).toBeUndefined();
    expect(tableNames(db)).toContain('notes');
    expect(meta(db, 'schema_hash')).toBe(schemaHash([...PLUGIN, ...later.add]));
    expect(installSchema(db, PLUGIN, 'f', later)).toBeUndefined(); // and reopens clean
  });

  test('a file mid-backfill gets the table before the upgrade finishes', () => {
    const db = atFormat1(20);
    const first = installSchema(db, PLUGIN, 'f', step()) as UpgradeRun;
    upgradeBatch(db, first);
    const later = step({ add: [...step().add, NOTES] });
    const again = installSchema(db, PLUGIN, 'f', later);
    expect(again?.active).toBe(true);
    expect(tableNames(db)).toContain('notes'); // before finish
    expect(versionOf(db)).toBe(1);
    expect(meta(db, 'upgrade_cursor')).toBe(3); // no second cursor insert: the row is where it was
    finish(db, again as UpgradeRun);
    expect(touched(db)).toEqual(Array(20).fill(1));
    expect(versionOf(db)).toBe(2);
    expect(meta(db, 'schema_hash')).toBe(schemaHash([...PLUGIN, ...later.add]));
    expect(installSchema(db, PLUGIN, 'f', later)).toBeUndefined();
  });

  test('the new schema hash is written with the cursor row, while the format waits for the end', () => {
    const db = atFormat1(5);
    installSchema(db, PLUGIN, 'f', step());
    expect(meta(db, 'upgrade_cursor')).toBe(0);
    expect(meta(db, 'schema_hash')).toBe(schemaHash([...PLUGIN, ...step().add]));
    expect(versionOf(db)).toBe(1);
  });

  test('a column added to a file that is live is refused, nothing runs', () => {
    const db = atFormat1(5);
    const first = installSchema(db, PLUGIN, 'f', step()) as UpgradeRun;
    upgradeBatch(db, first);
    const wider = step({
      add: [...step().add.slice(0, 1), 'ALTER TABLE cards ADD COLUMN more TEXT', ...step().add.slice(1)],
    });
    expect(() => installSchema(db, PLUGIN, 'f', wider)).toThrow(); // edited list: damaged, never run
    expect(columns(db)).toEqual(['id', 'title', 'done', 'touched']);
  });

  test('a CREATE-only `add` is refused by sentence, nothing runs: a new table alone is an append, not a format', () => {
    const db = atFormat1(3);
    const message = refused(() => installSchema(db, PLUGIN, 'f', step({ add: [NOTES], backfill: undefined })));
    expect(message).toContain('a sqlite step starts with at least one ALTER TABLE … ADD COLUMN');
    expect(message).toContain('a new table alone is an append, not a format');
    expect(tableNames(db)).not.toContain('notes');
    expect(versionOf(db)).toBe(1);
    expect(meta(db, 'upgrade_cursor')).toBeUndefined();
    expect(meta(db, 'schema_hash')).toBe(schemaHash(PLUGIN));
  });

  test('an ALTER after a CREATE in `add` is refused', () => {
    const db = atFormat1(3);
    expect(
      refused(() =>
        installSchema(db, PLUGIN, 'f', step({ add: [...step().add, NOTES, 'ALTER TABLE cards ADD COLUMN z TEXT'] })),
      ),
    ).toContain('refused');
    expect(tableNames(db)).not.toContain('notes');
    expect(columns(db)).toEqual(['id', 'title']);
  });
});

describe('statement shapes are checked as text, once (review item 2)', () => {
  const run = (db: SqliteHandle, over: Partial<SqliteStep>) => installSchema(db, PLUGIN, 'f', step(over));
  const nothingRan = (db: SqliteHandle, rows: number, tables: readonly string[]) => {
    expect(count(db, 'cards')).toBe(rows);
    expect(tableNames(db)).toEqual([...tables]);
    expect(columns(db)).toEqual(['id', 'title']);
  };

  test.each([
    ['B: a comment hides the shape', 'UPDATE cards SET done = 1 /* WHERE rowid > ? LIMIT ? IS NULL */ RETURNING rowid'],
    [
      'C: an OR beside the cursor',
      'UPDATE cards SET done = 1 WHERE done IS NULL OR rowid IN (SELECT rowid FROM cards WHERE rowid > ? LIMIT ?) RETURNING rowid',
    ],
    [
      'a second WHERE in SET',
      'UPDATE cards SET done = 1 WHERE done IS NULL OR 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid',
    ],
    [
      'a ? in SET',
      'UPDATE cards SET done = ? WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid',
    ],
    [
      'a guard on a column `add` does not create',
      'UPDATE cards SET done = 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND title IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid',
    ],
    ['a trailing statement', `${BACKFILL}; DELETE FROM cards`],
    ['a line comment', `${BACKFILL} -- hi`],
    ['text after RETURNING', `${BACKFILL} , done`],
  ])('backfill %s is refused by sentence and nothing ran', (_name, sql) => {
    const db = atFormat1(10);
    const tables = tableNames(db);
    expect(refused(() => run(db, { backfill: { sql, batch: 3 } }))).toContain('refused');
    nothingRan(db, 10, tables);
    expect(meta(db, 'upgrade_cursor')).toBeUndefined();
  });

  test('the documented shape is accepted, whitespace and case free, with a trailing semicolon', () => {
    const db = atFormat1(4);
    const sql = `update cards\n  set done = 1, touched = touched + 1\n  where rowid in (select rowid from cards where rowid > ? and done is null order by rowid limit ?)\n  returning rowid;`;
    expect(run(db, { backfill: { sql, batch: 3 } })?.active).toBe(true);
  });

  test.each([
    ['D: a second statement', 'ALTER TABLE cards ADD COLUMN x INTEGER; DROP TABLE cards'],
    ['a comment', 'ALTER TABLE cards ADD COLUMN x INTEGER -- hi'],
    ['a block comment', 'ALTER TABLE cards ADD COLUMN x /* y */ INTEGER'],
  ])('`add` with %s is refused and nothing ran', (_name, statement) => {
    const db = atFormat1(5);
    const tables = tableNames(db);
    expect(refused(() => run(db, { add: [statement], backfill: undefined }))).toContain('refused');
    expect(count(db, 'cards')).toBe(5);
    expect(tableNames(db)).toEqual(tables);
    expect(columns(db)).toEqual(['id', 'title']);
  });

  test('a CREATE tail statement with a second statement or a comment is refused (the plugin list and `add`)', () => {
    const db = atFormat1(5);
    const tables = tableNames(db);
    for (const bad of [
      'CREATE TABLE a (x INTEGER); DROP TABLE cards',
      'CREATE TABLE a (x INTEGER) -- hi',
      'CREATE TABLE a (x /* y */ INTEGER)',
    ]) {
      expect(refused(() => installSchema(db, [...PLUGIN, bad], 'f'))).toContain('refused');
      expect(refused(() => run(db, { add: [...step().add, bad] }))).toContain('refused');
    }
    expect(count(db, 'cards')).toBe(5);
    expect(tableNames(db)).toEqual(tables);
  });

  test('a trigger body is one statement; one that smuggles a second after its END is refused', () => {
    const db = atFormat1(5);
    const tables = tableNames(db);
    const ok = 'CREATE TRIGGER cards_t AFTER INSERT ON cards BEGIN SELECT 1; SELECT 2; END';
    const sneaky = `${ok}; DROP TABLE cards; END`;
    expect(refused(() => installSchema(db, [...PLUGIN, sneaky], 'f'))).toContain('refused');
    expect(
      refused(() =>
        installSchema(
          db,
          [...PLUGIN, "CREATE TRIGGER x AFTER INSERT ON cards BEGIN SELECT '; -- /*'; END; DROP TABLE cards"],
          'f',
        ),
      ),
    ).toContain('refused');
    expect(tableNames(db)).toEqual(tables);
    installSchema(db, [...PLUGIN, ok], 'f'); // the honest one is accepted
    expect(db.query("SELECT 1 FROM sqlite_master WHERE name = 'cards_t'")).toHaveLength(1);
  });

  test('the open-time probe compiles the backfill and runs nothing', () => {
    const db = atFormat1(10);
    // A statement that passes the text shape but names a column that does not exist: refused at open, no row written.
    const bad = BACKFILL.replace('touched = touched + 1', 'nosuch = 1');
    expect(refused(() => run(db, { backfill: { sql: bad, batch: 3 } }))).toContain('nosuch');
    expect(columns(db)).toEqual(['id', 'title']);
    // And a good statement leaves every row unwritten at open.
    run(db, {});
    expect(db.query<{ n: number }>('SELECT count(*) AS n FROM cards WHERE done IS NOT NULL')[0]?.n).toBe(0);
    expect(touched(db)).toEqual(Array(10).fill(0));
  });
});

describe('a backfill that fails marks the run failed (review item 3)', () => {
  const FAILING =
    'UPDATE cards SET done = 1, id = 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid';
  const request = (op: string, id = 1): WireRequest =>
    ({
      id,
      at: 1,
      startedAt: 0,
      deadlineMs: 1e12,
      op,
      sql: 'SELECT 1',
      params: [],
      shape: 'point',
    }) as unknown as WireRequest;

  test('every op then answers damaged upgrade_failed naming the file, and a fixed release resumes', () => {
    const db = atFormat1(6);
    const run = installSchema(db, PLUGIN, 'cards.sqlite', step({ backfill: { sql: FAILING, batch: 3 } })) as UpgradeRun;
    const first = answerRequest(db, request('upgrade'), 2, run);
    expect(first).toMatchObject({ ok: false, failure: { kind: 'damaged', damage: { reason: 'upgrade_failed' } } });
    for (const op of ['read', 'mutate', 'upgrade', 'claim']) {
      const reply = answerRequest(db, request(op), 2, run);
      expect(reply).toMatchObject({ ok: false, failure: { kind: 'damaged', damage: { reason: 'upgrade_failed' } } });
      expect(JSON.stringify(reply)).toContain('cards.sqlite');
    }
    expect(meta(db, 'upgrade_cursor')).toBe(0); // kept
    expect(versionOf(db)).toBe(1);
    // A fixed release opens the same file and resumes from the cursor.
    const fixed = installSchema(db, PLUGIN, 'f', step()) as UpgradeRun;
    finish(db, fixed);
    expect(versionOf(db)).toBe(2);
    expect(touched(db)).toEqual(Array(6).fill(1));
  });
});

describe('a once-handler over an upgrading store', () => {
  test('answers 503 store_upgrading with the percent, and says nothing ran', async () => {
    const { dbFailureResponse } = await import('../../worker-db/once.ts');
    const response = dbFailureResponse({ kind: 'upgrading', percent: 42 }, 'GET /v1/x');
    expect(response).toMatchObject({ status: 503, noEffect: true });
    expect(JSON.stringify(response)).toContain('store_upgrading');
    expect(JSON.stringify(response)).toContain('42%');
  });
});
