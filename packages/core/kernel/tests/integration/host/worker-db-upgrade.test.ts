import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { holdProblems } from '@ferretry/std/testing/gaps';
import type { StateFileDef, WorkerHandle, WorkersPort } from '../../../contract/index.ts';
import { systemClock } from '../../../host/adapters/clock.ts';
import { bunWorkers } from '../../../host/adapters/process.ts';
import { workersFor } from '../../../host/permissions.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { type MainSlice, SELF_CALLER, type WorkerDb, openWorkerDb, requestDigest } from '../../../worker-db/index.ts';
import { UpgradeStoreV1, upgradeStoreFailing, upgradeStoreV2 } from './fixtures/worker-db-upgrade-store.ts';

const V1 = new URL('./fixtures/worker-db-upgrade-v1.worker.ts', import.meta.url);
const V2 = new URL('./fixtures/worker-db-upgrade-v2.worker.ts', import.meta.url);
const FAILING = new URL('./fixtures/worker-db-upgrade-fail.worker.ts', import.meta.url);
const ROWS = 20_000;

const homes: string[] = [];
const opened: WorkerDb[] = [];
afterEach(async () => {
  for (const db of opened.splice(0)) await db.close();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function start(home: string, url: URL, def: StateFileDef) {
  const port = createStatePort({ home, pluginId: 'wdbu', fs: createMemoryHostFs(), files: [def] });
  const handles: WorkerHandle[] = [];
  const recording: WorkersPort = {
    start: (workerUrl, options) => {
      const handle = bunWorkers().start(workerUrl, options);
      handles.push(handle);
      return handle;
    },
  };
  const workers = workersFor(recording, () => (d, name) => port.sqliteGrant(d, name));
  const slices: MainSlice[] = [];
  const db = await openWorkerDb({ workers, url, def, clock: systemClock(), observe: slice => slices.push(slice) });
  opened.push(db);
  return { db, handles, slices, path: port.sqliteGrant(def).path };
}

/** A store the previous release wrote: format 1 and `ROWS` cards. */
async function formatOneStore(): Promise<string> {
  const home = await mkdtemp(`${tmpdir()}/fy-worker-db-up-`);
  homes.push(home);
  const old = await start(home, V1, UpgradeStoreV1);
  const filled = await old.db.mutate({
    request: { caller: SELF_CALLER, requestId: 'seed', digest: requestDigest('seed'), result: 'null' },
    statements: [
      {
        sql: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO cards (id, title) SELECT i, ? FROM n',
        params: [ROWS, 't'],
      },
    ],
  });
  expect(filled.ok).toBe(true);
  await old.db.close();
  return home;
}

const raw = <T>(path: string, sql: string): T[] => {
  const db = new Database(path, { readonly: true });
  try {
    return db.query(sql).all() as T[];
  } finally {
    db.close();
  }
};

const settle = async (db: WorkerDb): Promise<void> => {
  for (let spin = 0; spin < 12_000 && db.health().upgrading === true; spin++) await Bun.sleep(5);
};

describe('a worker-db file upgraded by its own worker', () => {
  test('the worker is killed between backfill batches and resumes: every row is updated exactly once', async () => {
    const home = await formatOneStore();
    const started = performance.now();
    const { db, handles, slices, path } = await start(home, V2, upgradeStoreV2(500));
    const openMs = performance.now() - started;
    expect(openMs).toBeLessThan(10_000); // the backfill is not part of the open

    // A call answers `upgrading` with a percent while it runs.
    const meanwhile = await db.read('SELECT count(*) AS n FROM cards');
    expect(meanwhile.ok).toBe(false);
    if (!meanwhile.ok) expect(meanwhile.error.kind).toBe('upgrading');
    expect(db.health().upgrading === true).toBe(true);
    expect(db.health().upgradePercent).toBeGreaterThanOrEqual(0); // doctor can say "upgrading (42%)"
    expect(db.health().upgradePercent).toBeLessThan(100);

    // Kill the worker once the cursor has moved but before the end.
    let killed = false;
    for (let spin = 0; spin < 5_000 && !killed && db.health().upgrading === true; spin++) {
      const cursor = raw<{ value: number }>(path, "SELECT value FROM meta WHERE key = 'upgrade_cursor'")[0]?.value;
      if (cursor !== undefined && cursor > 0 && cursor < ROWS) {
        await handles.at(-1)?.terminate();
        killed = true;
      } else await Bun.sleep(1);
    }
    expect(killed).toBe(true);

    await settle(db);
    expect(db.health().upgrading === true).toBe(false);
    expect(db.health().restarts).toBeGreaterThanOrEqual(1);
    expect(handles.length).toBeGreaterThanOrEqual(2);

    expect(
      raw<{ touched: number; n: number }>(path, 'SELECT touched, count(*) AS n FROM cards GROUP BY touched'),
    ).toEqual([{ touched: 1, n: ROWS }]);
    expect(raw<{ user_version: number }>(path, 'PRAGMA user_version')[0]?.user_version).toBe(2);
    expect(raw(path, "SELECT 1 FROM meta WHERE key = 'upgrade_cursor'")).toHaveLength(0);
    const after = await db.read<{ n: number }>('SELECT count(*) AS n FROM cards');
    expect(after.ok && after.value[0]?.n).toBe(ROWS);
    const worst = Math.max(...slices.map(s => s.ms));
    console.info(`worker-db upgrade (M): open ${openMs.toFixed(0)} ms, worst main-thread slice ${worst.toFixed(2)} ms`);
    expect(
      holdProblems(
        slices.map(slice => slice.ms),
        50,
      ),
    ).toEqual([]);
  }, 60_000);

  test('a reopened, finished store opens straight to its new format', async () => {
    const home = await formatOneStore();
    const first = await start(home, V2, upgradeStoreV2(500));
    await settle(first.db);
    await first.db.close();
    const second = await start(home, V2, upgradeStoreV2(500));
    expect(second.db.health().upgrading === true).toBe(false);
    const rows = await second.db.read<{ n: number }>('SELECT count(*) AS n FROM cards WHERE touched = 1');
    expect(rows.ok && rows.value[0]?.n).toBe(ROWS);
  }, 60_000);

  test('a backfill that fails: health stops saying "upgrading", every call says damaged, the cursor stays', async () => {
    const home = await formatOneStore();
    const { db, path } = await start(home, FAILING, upgradeStoreFailing());
    let answer = await db.read('SELECT 1');
    for (let spin = 0; spin < 2_000 && !(!answer.ok && answer.error.kind === 'damaged'); spin++) {
      await Bun.sleep(5);
      answer = await db.read('SELECT 1');
    }
    expect(!answer.ok && answer.error.kind).toBe('damaged');
    if (!answer.ok && answer.error.kind === 'damaged') expect(answer.error.damage.reason).toBe('upgrade_failed');
    for (let spin = 0; spin < 2_000 && db.health().upgrading === true; spin++) await Bun.sleep(5);
    expect(db.health().upgrading).toBeUndefined(); // never "upgrading 42%" for a stopped file
    expect(db.health().lastError).toContain('wdbu.sqlite');
    expect(raw<{ value: number }>(path, "SELECT value FROM meta WHERE key = 'upgrade_cursor'")).toHaveLength(1);
    expect(raw<{ user_version: number }>(path, 'PRAGMA user_version')[0]?.user_version).toBe(1);
  }, 60_000);
});
