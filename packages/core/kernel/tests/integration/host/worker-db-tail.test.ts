/**
 * CORE-78 on real worker threads: an appended `CREATE INDEX` that takes seconds is built AFTER the open (outside the open
 * deadline), the store answers `upgrading` (no percent) while it builds, a killed worker resumes with what is left, and a
 * build is not mistaken for a stuck worker.
 */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { StateFileDef, WorkerHandle, WorkersPort } from '../../../contract/index.ts';
import { systemClock } from '../../../host/adapters/clock.ts';
import { bunWorkers } from '../../../host/adapters/process.ts';
import { workersFor } from '../../../host/permissions.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { type WorkerDb, openWorkerDb } from '../../../worker-db/index.ts';
import { TailStepStore, TailStore } from './fixtures/worker-db-tail-store.ts';

const V1 = new URL('./fixtures/worker-db-tail-v1.worker.ts', import.meta.url);
const V2 = new URL('./fixtures/worker-db-tail-v2.worker.ts', import.meta.url);
const STEP = new URL('./fixtures/worker-db-tail-step.worker.ts', import.meta.url);
const BAD = new URL('./fixtures/worker-db-tail-bad.worker.ts', import.meta.url);
const ROWS = 500; // ~2.5 ms of index build a row: a 1.2 s build, still far past the 100 ms and 400 ms deadlines below

const homes: string[] = [];
const opened: WorkerDb[] = [];
afterEach(async () => {
  for (const db of opened.splice(0)) await db.close();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function start(
  home: string,
  url: URL,
  options: { deadlineMs?: number; tailDeadlineMs?: number } = {},
  def: StateFileDef = TailStore,
) {
  const port = createStatePort({ home, pluginId: 'wdbt', fs: createMemoryHostFs(), files: [def] });
  const handles: WorkerHandle[] = [];
  const recording: WorkersPort = {
    start: (workerUrl, startOptions) => {
      const handle = bunWorkers().start(workerUrl, startOptions);
      handles.push(handle);
      return handle;
    },
  };
  const workers = workersFor(recording, () => (d, name) => port.sqliteGrant(d, name));
  const db = await openWorkerDb({ workers, url, def, clock: systemClock(), ...options });
  opened.push(db);
  return { db, handles, path: port.sqliteGrant(def).path };
}

/** A file the previous release built: the table and `ROWS` cards, no index yet. */
async function beforeTheIndex(): Promise<string> {
  const home = await mkdtemp(`${tmpdir()}/fy-worker-db-tail-`);
  homes.push(home);
  const old = await start(home, V1);
  await old.db.close();
  const raw = new Database(old.path);
  raw.run(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${ROWS}) INSERT INTO cards (id, title) SELECT i, 't' FROM n`,
  );
  raw.close();
  return home;
}

const indexes = (path: string): string[] => {
  const raw = new Database(path, { readonly: true });
  try {
    return (
      raw.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'cards_%' ORDER BY name").all() as {
        name: string;
      }[]
    ).map(row => row.name);
  } finally {
    raw.close();
  }
};
const waitBuilt = async (db: WorkerDb): Promise<void> => {
  for (let spin = 0; spin < 12_000 && db.health().upgrading === true; spin++) await Bun.sleep(5);
};

describe('an appended CREATE INDEX is built after the open, not inside it', () => {
  test('open returns at once, calls answer upgrading with no percent meanwhile, then the index exists and the store serves', async () => {
    const home = await beforeTheIndex();
    const started = performance.now();
    const { db, path } = await start(home, V2, { deadlineMs: 100 }); // 5 x 100 ms: a build mistaken for a hang would be killed
    const openMs = performance.now() - started;

    expect(db.health().upgrading).toBe(true);
    expect(db.health().upgradePercent).toBeUndefined();
    const meanwhile = await db.read('SELECT count(*) AS n FROM cards');
    expect(meanwhile).toEqual({ ok: false, error: { kind: 'upgrading' } });
    expect(indexes(path)).toEqual([]); // the build is still running: nothing of it has committed

    await waitBuilt(db);
    expect(db.health().upgrading).toBeUndefined();
    expect(db.health().restarts).toBe(0); // the 100 ms deadline did not kill the build
    expect(indexes(path)).toEqual(['cards_slow', 'cards_title']);
    expect(await db.read('SELECT count(*) AS n FROM cards', [], { deadlineMs: 4_000 })).toEqual({
      ok: true,
      value: [{ n: ROWS }],
    });
    console.info(
      `worker-db tail (CORE-78): open ${openMs.toFixed(0)} ms for a ${ROWS}-row file with a multi-second index`,
    );
    expect(openMs).toBeLessThan(1_500);
  }, 60_000);

  test('the worker is killed mid-build and resumes: every index exists exactly once, rows untouched', async () => {
    const home = await beforeTheIndex();
    const { db, handles, path } = await start(home, V2);
    await Bun.sleep(300); // inside the first, slow statement
    expect(db.health().upgrading).toBe(true); // still building: the kill really lands mid-build
    await handles.at(-1)?.terminate();
    for (let spin = 0; spin < 2_000 && db.health().restarts < 1; spin++) await Bun.sleep(5);
    await waitBuilt(db);
    expect(db.health().restarts).toBeGreaterThanOrEqual(1);
    expect(indexes(path)).toEqual(['cards_slow', 'cards_title']);
    expect(await db.read('SELECT count(*) AS n FROM cards', [], { deadlineMs: 4_000 })).toMatchObject({
      ok: true,
      value: [{ n: ROWS }],
    });
  }, 60_000);

  test('a statement that outlasts tailDeadlineMs is treated as stuck: the worker is restarted and lastError says so', async () => {
    const home = await beforeTheIndex();
    const { db } = await start(home, V2, { tailDeadlineMs: 400 });
    let said: string | undefined;
    for (let spin = 0; spin < 4_000 && said === undefined; spin++) {
      said = db.health().lastError; // the first sentence: a later failed reopen (the old thread still holds the file) replaces it
      await Bun.sleep(1);
    }
    expect(said).toContain('did not finish building a schema statement in 400 ms');
  }, 60_000);

  test('a statement that cannot build: every call says damaged upgrade_failed, health stops saying upgrading', async () => {
    const home = await beforeTheIndex();
    const { db } = await start(home, BAD);
    let answer = await db.read('SELECT 1');
    for (let spin = 0; spin < 2_000 && !(!answer.ok && answer.error.kind === 'damaged'); spin++) {
      await Bun.sleep(5);
      answer = await db.read('SELECT 1');
    }
    expect(!answer.ok && answer.error.kind).toBe('damaged');
    if (!answer.ok && answer.error.kind === 'damaged') {
      expect(answer.error.damage.reason).toBe('upgrade_failed');
      expect(answer.error.damage.sentence).toContain('building the schema stopped');
    }
    for (let spin = 0; spin < 2_000 && db.health().upgrading === true; spin++) await Bun.sleep(5);
    expect(db.health().upgrading).toBeUndefined();
    expect(db.health().lastError).toContain('wdbt.sqlite');
  }, 60_000);

  test('a format step with a backfill AND an appended CREATE INDEX opens: the tail builds, the backfill runs, the store serves (no deadlock)', async () => {
    const home = await beforeTheIndex();
    const { db, path } = await start(home, STEP, {}, TailStepStore);
    await waitBuilt(db);
    expect(db.health().upgrading).toBeUndefined();
    expect(db.health().lastError).toBeUndefined();
    expect(indexes(path)).toEqual(['cards_title']);
    const raw = new Database(path, { readonly: true });
    try {
      expect(raw.query('SELECT count(*) AS n FROM cards WHERE done IS NULL').get()).toEqual({ n: 0 });
      expect(raw.query('PRAGMA user_version').get()).toEqual({ user_version: 2 });
    } finally {
      raw.close();
    }
    expect(await db.read('SELECT count(*) AS n FROM cards', [], { deadlineMs: 4_000 })).toEqual({
      ok: true,
      value: [{ n: ROWS }],
    });
  }, 60_000);

  test('a reopened, fully built store opens straight away with nothing to build', async () => {
    const home = await beforeTheIndex();
    const first = await start(home, V2);
    await waitBuilt(first.db);
    await first.db.close();
    const second = await start(home, V2);
    expect(second.db.health().upgrading).toBeUndefined();
  }, 60_000);
});
