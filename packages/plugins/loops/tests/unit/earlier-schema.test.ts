/**
 * A `loops.sqlite` of the 5.0 build at 784048c8f9 (round-run states without `'completed'`, which came in 8fa129e0df) is rebuilt in
 * place by the kernel's open (`LOOPS_EARLIER`), keeps every row, and then takes `'completed'`; a file built after it (a current
 * prefix of the live list) opens untouched; a statement appended since is built by the tail, not lost; a rebuild that fails leaves
 * the old file whole. A file of a build from before 784048c8f9 is not covered and stays damaged.
 */
import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { type SqliteHandle } from '@ferretry/kernel/contract';
import { installSchema, openSchema, StoreDamagedError, schemaHash } from '@ferretry/kernel/worker-db';
import { LOOPS_EARLIER, LOOPS_SCHEMA } from '../../daemon/lib/schema.ts';
import { LOOPS_SCHEMA_784048C8F9 } from '../../daemon/lib/schema-earlier.ts';

/** `schemaHash` of the list in `git show 784048c8f9:packages/plugins/loops/daemon/lib/schema.ts` (the old 5.0 build), measured, not derived. */
const OLD_BUILD_HASH = 'cc4489b3ea0ea7f4c56f1ac14da99dc1c0459cf06d8f56088409c1ee7e5f652d';
const FILE = 'loops.sqlite';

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

const EARLIER = LOOPS_EARLIER[0] as (typeof LOOPS_EARLIER)[number];
const hashOf = (db: SqliteHandle): string | undefined =>
  db.query<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_hash'")[0]?.value;
const tables = (db: SqliteHandle): string[] =>
  db
    .query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map(row => row.name);
const counts = (db: SqliteHandle): Record<string, number> =>
  Object.fromEntries(
    tables(db).map(name => [name, db.query<{ n: number }>(`SELECT count(*) AS n FROM "${name}"`)[0]?.n ?? -1]),
  );
const open = (db: SqliteHandle, earlier = LOOPS_EARLIER) => {
  const opened = openSchema(db, LOOPS_SCHEMA, FILE, undefined, 'creates', earlier);
  // Open rebuilds the old CHECK; the ordinary tail builds every appended table afterwards.
  installSchema(db, LOOPS_SCHEMA, FILE);
  return opened;
};

/** Rows in the tables a real machine fills, including one run in each of the four old states. */
function fill(db: SqliteHandle): void {
  const rows: readonly (readonly [string, readonly unknown[]])[] = [
    ["INSERT INTO loops (slug, project, creator) VALUES ('l', 'p', 'me')", []],
    [
      "INSERT INTO runs (run_id, loop_id, project, trigger_key, round, state) VALUES ('L1:r1', 'L1', 'p', 'k', 1, 'queued')",
      [],
    ],
    ["INSERT INTO cursors (source, version) VALUES ('s', 3)", []],
    ["INSERT INTO halt (id, at, by) VALUES (1, 5, 'me')", []],
    ["INSERT INTO blocks (scope, reason, since) VALUES ('p', 'r', 1)", []],
    ["INSERT INTO rounds (task, n, head_sha, state, started_at) VALUES ('F1', 1, 'abc', 'building', 1)", []],
    [
      "INSERT INTO round_roles (task, round, ferret, role, lead, started_at) VALUES ('F1', 1, 'f', 'reviewer', 'lead', 1)",
      [],
    ],
    [
      "INSERT INTO watches (task, state, spec_json, stats_json, lead, creator, started_at) VALUES ('F1', 'active', '{}', '{}', 'l', 'c', 1)",
      [],
    ],
    ["INSERT INTO checks (task, tick_at, at, outcome, reason) VALUES ('F1', 1, 1, 'quiet', 'r')", []],
    ...(['active', 'passed', 'tripped', 'stopped'] as const).map(
      (state, at) =>
        [
          "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at, generation) VALUES (?, 'p', 'lead', ?, ?, ?, ?, ?, ?)",
          [
            `F${at + 10}`,
            state,
            state === 'active' ? null : `why ${state}`,
            `{"at":${at}}`,
            at + 1,
            state === 'active' ? null : at + 100,
            at + 2,
          ],
        ] as const,
    ),
  ];
  for (const [sql, params] of rows) db.run(sql, params);
}

/** A file the OLD 5.0 build made: the standard tables, the earlier list, its hash, rows. */
function oldFile(): SqliteHandle {
  const db = memory();
  installSchema(db, EARLIER.list, FILE);
  fill(db);
  return db;
}

const completed = (db: SqliteHandle): void => {
  db.run(
    "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F99', 'p', 'lead', 'completed', 'built by hand', '{}', 9)",
  );
};

describe("the earlier loops list is the old build's", () => {
  test('its hash is the one the old 5.0 build stored, and it differs from the current one', () => {
    expect(EARLIER.list).toBe(LOOPS_SCHEMA_784048C8F9);
    expect(schemaHash(EARLIER.list)).toBe(OLD_BUILD_HASH);
    expect(schemaHash(LOOPS_SCHEMA)).not.toBe(OLD_BUILD_HASH);
    expect(EARLIER.list).toHaveLength(56);
  });

  test("it is today's list but for the one edited statement (so a rebuilt file IS the current prefix)", () => {
    const edited = EARLIER.list.flatMap((statement, at) => (statement === LOOPS_SCHEMA[at] ? [] : [at]));
    expect(edited).toHaveLength(1);
    const at = edited[0] as number;
    expect(EARLIER.list[at]).toContain('CREATE TABLE round_runs');
    expect(EARLIER.list[at]).not.toContain("'completed'");
    expect(LOOPS_SCHEMA[at]).toContain("'completed'");
  });
});

describe("a file built before 'completed' was a run state", () => {
  test('RED without the step: the open says damaged and leaves the file as it was', () => {
    const db = oldFile();
    expect(() => open(db, [])).toThrow(StoreDamagedError);
    expect(hashOf(db)).toBe(OLD_BUILD_HASH);
    expect(() => completed(db)).toThrow();
  });

  test('opens in place: every row kept, the hash current, and a run may now be completed', () => {
    const db = oldFile();
    const before = counts(db);
    expect(before.round_runs).toBe(4);
    const kept = db.query('SELECT * FROM round_runs ORDER BY task');
    const opened = open(db);
    expect(opened.run).toBeUndefined();
    expect(opened.tail.steps).toHaveLength(LOOPS_SCHEMA.length - EARLIER.list.length);
    expect(hashOf(db)).toBe(schemaHash(LOOPS_SCHEMA));
    expect(counts(db)).toMatchObject(before);
    expect(counts(db).round_money_runs).toBe(0);
    expect(counts(db).round_money_members).toBe(0);
    expect(db.query('SELECT * FROM round_runs ORDER BY task')).toEqual(kept);
    completed(db);
    expect(db.query<{ state: string }>("SELECT state FROM round_runs WHERE task = 'F99'")[0]?.state).toBe('completed');
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'round_runs_state'")).toHaveLength(1);
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'round_runs_new'")).toHaveLength(0);
    expect(db.query('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
  });

  test('the rebuilt file keeps the CHECK: a state nobody knows is still refused', () => {
    const db = oldFile();
    open(db);
    expect(() =>
      db.run(
        "INSERT INTO round_runs (task, project, lead, state, config, started_at) VALUES ('x', 'p', 'l', 'bogus', '{}', 1)",
      ),
    ).toThrow();
  });

  test('opening it a second time changes nothing (idempotent)', () => {
    const db = oldFile();
    open(db);
    completed(db);
    const before = counts(db);
    open(db);
    expect(hashOf(db)).toBe(schemaHash(LOOPS_SCHEMA));
    expect(counts(db)).toEqual(before);
  });

  test('a statement appended to the list after the earlier one was written is built by the tail, not lost', () => {
    const db = oldFile();
    const later = 'CREATE TABLE later_table (id INTEGER PRIMARY KEY)';
    const grown = [...LOOPS_SCHEMA, later];
    const opened = openSchema(db, grown, FILE, undefined, 'creates', LOOPS_EARLIER);
    expect(opened.tail.steps).toEqual([
      ...LOOPS_SCHEMA.slice(EARLIER.list.length).map((sql, offset) => ({
        sql,
        hash: schemaHash(LOOPS_SCHEMA.slice(0, EARLIER.list.length + offset + 1)),
      })),
      { sql: later, hash: schemaHash(grown) },
    ]);
    expect(hashOf(db)).toBe(schemaHash(LOOPS_SCHEMA.slice(0, EARLIER.list.length)));
    expect(hashOf(db)).not.toBe(schemaHash(grown));
  });

  test('a rebuild that fails midway leaves the old file valid: old hash, old table, old rows', () => {
    const db = oldFile();
    const before = counts(db);
    const broken = [{ list: EARLIER.list, rebuild: [...EARLIER.rebuild.slice(0, 3), 'DROP TABLE nothing_here'] }];
    expect(() => open(db, broken)).toThrow();
    expect(hashOf(db)).toBe(OLD_BUILD_HASH);
    expect(counts(db)).toEqual(before);
    expect(tables(db)).not.toContain('round_runs_new');
    expect(() => completed(db)).toThrow();
    open(db);
    completed(db);
  });
});

describe("a file built AFTER 'completed' was added", () => {
  test('the current list builds it, a new run may be completed, and the next open is a no-op that needs no earlier list', () => {
    const db = memory();
    installSchema(db, LOOPS_SCHEMA, FILE);
    fill(db);
    completed(db);
    const before = counts(db);
    expect(hashOf(db)).toBe(schemaHash(LOOPS_SCHEMA));
    open(db);
    open(db, []);
    expect(hashOf(db)).toBe(schemaHash(LOOPS_SCHEMA));
    expect(counts(db)).toEqual(before);
  });

  test('a file of some other schema stays damaged', () => {
    const db = oldFile();
    db.run("UPDATE meta SET value = 'someone else' WHERE key = 'schema_hash'");
    expect(() => open(db)).toThrow(StoreDamagedError);
  });
});
