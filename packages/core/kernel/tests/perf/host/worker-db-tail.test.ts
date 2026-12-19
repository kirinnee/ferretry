/**
 * The SPEED half of `../../unit/worker-db-tail.test.ts` and `../../integration/host/worker-db-tail.test.ts` (CORE-78):
 * on a real WAL file with 300,000 rows, opening it with two appended `CREATE INDEX` statements pending does NONE of the
 * building (open stays under 50 ms and under a tenth of the build), and the tail then completes one statement per call.
 * The row count is chosen so the whole file stays well inside the CI budget (the build is ~1 s here).
 */
import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { SqliteHandle } from '../../../contract/index.ts';
import { installSchema, openSchema, runTailStep, tailPending } from '../../../worker-db/ops.ts';

const ROWS = Number(process.env.FY_BENCH_ROWS ?? 300_000);
const OPEN_BUDGET_MS = 50;
const homes: string[] = [];
afterAll(async () => {
  for (const home of homes) await rm(home, { recursive: true, force: true });
});

const PLUGIN = ['CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL)'];
const TAIL = ['CREATE INDEX cards_title ON cards (title)', 'CREATE INDEX cards_body ON cards (body, title)'];

describe('an appended CREATE INDEX over a large file does not hold the open', () => {
  test(`${ROWS} rows: open builds nothing (< ${OPEN_BUDGET_MS} ms), then each tail call builds one index`, async () => {
    const home = await mkdtemp(`${tmpdir()}/fy-worker-db-tail-bench-`);
    homes.push(home);
    const database = new Database(`${home}/bench.sqlite`, { create: true, strict: true });
    database.exec('PRAGMA journal_mode = WAL');
    database.exec('PRAGMA synchronous = NORMAL');
    const db: SqliteHandle = {
      query: <Row>(sql: string, params: readonly unknown[] = []) =>
        database.query(sql).all(...(params as never[])) as Row[],
      run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
      transaction: fn => database.transaction(fn)(),
      close: () => database.close(),
    };
    installSchema(db, PLUGIN);
    db.run(
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO cards (id, title, body) SELECT i, ?, ? || i FROM n',
      [ROWS, 'a card title', 'x'.repeat(60)],
    );

    const openStarted = performance.now();
    const { tail } = openSchema(db, [...PLUGIN, ...TAIL], 'bench');
    const openMs = performance.now() - openStarted;
    expect(tail.steps).toHaveLength(2);

    const buildStarted = performance.now();
    while (tailPending(tail)) runTailStep(db, tail);
    const buildMs = performance.now() - buildStarted;
    console.info(
      `worker-db tail (CORE-78): ${ROWS} rows, open ${openMs.toFixed(1)} ms, two CREATE INDEX built after open in ${buildMs.toFixed(0)} ms`,
    );
    expect(openMs).toBeLessThan(OPEN_BUDGET_MS);
    expect(openMs).toBeLessThan(buildMs / 10);
    expect(
      db.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'cards_%' AND type = 'index'")[0]
        ?.n,
    ).toBe(2);
    database.close();
  }, 60_000);
});
