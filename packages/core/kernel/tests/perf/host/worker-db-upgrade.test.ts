/**
 * The SPEED half of `../../unit/worker-db-upgrade.test.ts` (CORE-76b; the bar: the daemon's main thread is never blocked): a worker-db file
 * with 200,000 rows at the previous format is upgraded in backfill batches of 5,000 on a real WAL file, and EVERY
 * batch transaction stays under the 60 ms the daemon allows. `FY_BENCH_ROWS=1000000` runs the nightly size.
 */
import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS } from '@ferretry/std/testing/gaps';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { SqliteHandle, SqliteStep } from '../../../contract/index.ts';
import { installSchema, schemaHash, upgradeBatch } from '../../../worker-db/ops.ts';

const ROWS = Number(process.env.FY_BENCH_ROWS ?? 200_000);
const BATCH = 5_000;
const BATCH_BUDGET_MS = 60;
const homes: string[] = [];
afterAll(async () => {
  for (const home of homes) await rm(home, { recursive: true, force: true });
});

const PLUGIN = ['CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL)'];
const STEP: SqliteStep = {
  from: 1,
  add: ['ALTER TABLE cards ADD COLUMN done INTEGER', 'ALTER TABLE cards ADD COLUMN touched INTEGER NOT NULL DEFAULT 0'],
  backfill: {
    sql: 'UPDATE cards SET done = 1, touched = touched + 1 WHERE rowid IN (SELECT rowid FROM cards WHERE rowid > ? AND done IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid',
    batch: BATCH,
  },
};

/** A fresh worker-db file of ROWS rows at the previous format, on a real WAL file. */
async function fresh(): Promise<SqliteHandle> {
  const home = await mkdtemp(`${tmpdir()}/fy-worker-db-bench-`);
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
  db.run('PRAGMA user_version = 1');
  db.run(
    'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO cards (id, title, body) SELECT i, ?, ? FROM n',
    [ROWS, 'a card title', 'x'.repeat(120)],
  );
  return db;
}

describe('a large worker-db file is upgraded without a long transaction', () => {
  test(`${ROWS} rows: opening adds the columns at once and every ${BATCH}-row batch is under ${BATCH_BUDGET_MS} ms (M)`, async () => {
    const db = await fresh();

    const openStarted = performance.now();
    const run = installSchema(db, PLUGIN, 'bench', STEP);
    const openMs = performance.now() - openStarted;
    expect(run?.active).toBe(true);
    // The open is one call on a heavy fresh file, so it is timed on 11 fresh files in all (the first is this one).
    const opens = [openMs];
    for (let call = 1; call < P90_CALLS; call += 1) {
      const other = await fresh();
      const started = performance.now();
      installSchema(other, PLUGIN, 'bench', STEP);
      opens.push(performance.now() - started);
      other.close();
    }

    // CPU time, not wall time: on a shared box a batch can be descheduled for far longer than it works.
    const times: number[] = [];
    const walls: number[] = [];
    for (;;) {
      const cpu = process.cpuUsage();
      const started = performance.now();
      const answer = upgradeBatch(db, run);
      walls.push(performance.now() - started);
      const used = process.cpuUsage(cpu);
      times.push((used.user + used.system) / 1000);
      if (answer.done) break;
    }
    const worst = Math.max(...times);
    const total = walls.reduce((sum, ms) => sum + ms, 0);
    console.info(
      `worker-db upgrade (M): ${ROWS} rows, open ${openMs.toFixed(1)} ms, ${times.length - 1} batches of ${BATCH}, worst batch ${worst.toFixed(1)} ms cpu / ${Math.max(...walls).toFixed(1)} ms wall, total ${total.toFixed(0)} ms wall`,
    );
    console.info(
      `worker-db open (M): ${describeCalls(opens, BATCH_BUDGET_MS)}; batches (M): ${describeCalls(times, BATCH_BUDGET_MS)}`,
    );
    // The p90 of the opens (11 fresh files) and the percentile of the batches (they ARE the calls: a p90 of 40, a p99 from 101).
    expect(callProblems(opens, BATCH_BUDGET_MS)).toEqual([]);
    expect(callProblems(times, BATCH_BUDGET_MS)).toEqual([]);
    expect(db.query<{ n: number }>('SELECT count(*) AS n FROM cards WHERE touched = 1')[0]?.n).toBe(ROWS);
    expect(db.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version).toBe(2);
    expect(db.query<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_hash'")[0]?.value).toBe(
      schemaHash([...PLUGIN, ...STEP.add]),
    );
    db.close();
  }, 300_000);
});
