/**
 * CORE-80 on real worker threads: `close()` means the file is released. Closed and at once opened by a raw writer, the
 * file is never `database is locked` (the old thread had not really stopped when `terminate()` resolved).
 */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { rig } from './fixtures/worker-db-rig.ts';

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** The full count is the nightly run (FY_TEST_FULL=1); the blocking run keeps the same promise on fewer rounds. */
const ROUNDS = process.env.FY_TEST_FULL === '1' ? 200 : 25;

describe('close() resolves only once the file is released', () => {
  test(`${ROUNDS} open-then-close rounds, each followed at once by a raw writer: none is locked`, async () => {
    const home = await mkdtemp(`${tmpdir()}/fy-worker-db-close-`);
    homes.push(home);
    const rounds = await rig(home);
    const locked: string[] = [];
    const started = performance.now();
    for (let round = 0; round < ROUNDS; round++) {
      const db = await rounds.open();
      await db.read('SELECT 1');
      await db.close();
      try {
        const raw = new Database(rounds.path);
        raw.run('PRAGMA busy_timeout = 0');
        raw.run('CREATE TABLE IF NOT EXISTS probe (n INTEGER)');
        raw.run('INSERT INTO probe (n) VALUES (?)', [round]);
        raw.close();
      } catch (error) {
        locked.push(`round ${round}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    console.info(
      `worker-db close (CORE-80): ${ROUNDS} rounds in ${(performance.now() - started).toFixed(0)} ms, ${locked.length} locked`,
    );
    expect(locked).toEqual([]);
  }, 120_000);

  test('close is idempotent and a second close resolves at once', async () => {
    const home = await mkdtemp(`${tmpdir()}/fy-worker-db-close-`);
    homes.push(home);
    const rounds = await rig(home);
    const db = await rounds.open();
    await Promise.all([db.close(), db.close()]);
    await db.close();
    expect(db.health().state).toBe('closed');
  }, 30_000);
});
