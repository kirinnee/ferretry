import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { type FerretId, FerretsPort, Harnesses, Runners } from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';
import { waitFor } from '../support/wait-for.ts';

/**
 * CORE-79 THROUGH THE REAL DAEMON WIRING (daemon/index.ts: hold, the background read, the stop flag, the gated reads): a
 * boot whose lineage database cannot be opened (twice: the boot's read and the first retry) never writes it. The archived
 * rows and the half-done purge's tombstone are exactly what they were after the boot and after the reconcile, and the
 * purge pass then finishes the half-done purge. A REAL worker thread over a real sqlite file; the clock is driven.
 *
 * CI only (integration tier). Fixture values only.
 */

const harnessPlugin = implementDaemon(
  definePlugin({
    id: 'claude-code',
    title: 'Claude Code (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
  }),
  { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
);
const runnerPlugin = implementDaemon(
  definePlugin({
    id: 'terminals',
    title: 'Terminals (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
  }),
  { build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }) },
);

/** A plugin that needs the Ferrets port, as Usage does: the way a test reads what the port says to a consumer. */
const consumer = implementDaemon(
  definePlugin({
    id: 'usage',
    title: 'Usage (probe)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    needs: { ferrets: FerretsPort },
  }),
  { build: () => ({}) },
);

/** The test host keeps its worker databases under `tmpdir()`: pointing it at a folder of our own names the file. */
let sandbox: string;
let previousTmp: string | undefined;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'fy-core79-'));
  previousTmp = process.env.TMPDIR;
  process.env.TMPDIR = sandbox;
});
afterEach(() => {
  if (previousTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmp;
  rmSync(sandbox, { recursive: true, force: true });
});

/** The lineage database file the host's worker opened (`<workers home>/ferrets/lineage.sqlite`). */
const databasePath = (): string => {
  const home = readdirSync(sandbox).find(name => name.startsWith('fy-test-workers-'));
  if (home === undefined) throw new Error('the host opened no worker database');
  return join(sandbox, home, 'ferrets', 'lineage.sqlite');
};

const boot = async (): Promise<TestHost> =>
  await testHost({
    everyDirectory: true,
    workerThreads: true,
    plugins: [ferrets, harnessPlugin, runnerPlugin, consumer],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });

const start = async (h: TestHost, folder: string): Promise<string> => {
  const started = await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': randomUUID() },
    body: { folder, prompt: 'work' },
  });
  expect(started.status).toBeLessThan(300);
  return started.json<{ id: string }>().id;
};

describe('a boot whose lineage database cannot be read', () => {
  test('writes nothing to it; the read repeats in the background, reconciles once, and the purge pass finishes the half-done purge', async () => {
    const first = await boot();
    const archived = await start(first, '/work/archived');
    const purging = await start(first, '/work/purging');
    const live = await start(first, '/work/live');
    for (const id of [archived, purging])
      expect(
        (await first.request('POST', `/v1/ferrets/${id}/stop`, { query: { how: 'now' }, body: {} })).status,
      ).toBeLessThan(300);
    await first.settle();
    // The mirror writes a moment after a change: let it, then say who is archived and who is half purged.
    await first.clock.advance(1_000);
    const path = databasePath();
    await waitFor(() => {
      const db = new Database(path, { readonly: true });
      try {
        return (db.query('SELECT COUNT(*) AS n FROM lineage').get() as { n: number }).n === 3;
      } finally {
        db.close();
      }
    }, 'the three ferrets reach the lineage database');
    const seed = new Database(path);
    seed.run('PRAGMA busy_timeout = 5000');
    seed.run('UPDATE lineage SET archived = 1 WHERE id = ?', [archived]);
    // A ferret is archived after it ended: the archive instant is one millisecond past its end (the reconcile keeps a stopped
    // ferret whose record moved AFTER the archive instant).
    seed.run(
      'INSERT OR REPLACE INTO archive_info (id, archived_at, name, config_created_at, config_updated_at, last_sequence, updated_at) VALUES (?, (SELECT ended_at FROM lineage WHERE id = ?) + 1, ?, NULL, NULL, 3, NULL)',
      [archived, archived, 'kept-name'],
    );
    seed.run('UPDATE lineage SET archived = 2 WHERE id = ?', [purging]);
    seed.run('PRAGMA wal_checkpoint(TRUNCATE)');
    const snapshot = () => {
      const db = new Database(path, { readonly: true });
      try {
        return {
          lineage: db.query('SELECT * FROM lineage ORDER BY id').all(),
          info: db.query('SELECT * FROM archive_info ORDER BY id').all(),
        };
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    seed.close();
    expect(before.info).toHaveLength(1);
    // Keep a whole copy, then put a FOLDER where the file was: the next open fails, whatever the user running the test is.
    const aside = join(sandbox, 'aside.sqlite');
    cpSync(path, aside);
    rmSync(path);
    rmSync(`${path}-wal`, { force: true });
    rmSync(`${path}-shm`, { force: true });
    mkdirSync(path);

    const second = await first.restart();
    await second.settle();
    const listed = async () =>
      (await second.request('GET', '/v1/ferrets'))
        .json<{ id: string }[]>()
        .map(each => each.id)
        .sort();
    const said = (text: string) => second.logs.filter(each => each.message.includes(text)).length;
    // The boot could not read the index: it says so once, the mirror is held, every ferret on disk is read and held live (the
    // declared residual), and the retention passes ask the database nothing.
    expect(said('the lineage index could not be read, so no ferret is archived or deleted')).toBe(1);
    expect(await listed()).toEqual([archived, live, purging].sort());
    // Insights asks who is archived: an index nobody could read is "not known", never "nobody", so it deletes nothing.
    const archivedFerrets = () => second.provided(FerretsPort, 'usage').archivedFerrets?.();
    expect(archivedFerrets()).toBeUndefined();
    const FAR = instantFromEpochMs(Date.parse('2030-01-01T00:00:00.000Z'));
    expect(await second.retention.due('ferret', 'delete', FAR, 10)).toEqual([]);
    expect(await second.retention.due('ferret', 'archive', FAR, 10)).toEqual([]);
    // The background read: 1 s later it fails again (the second failure), 2 s after that the file is back and it is read.
    await second.clock.advance(1_000);
    await second.settle();
    expect(await listed()).toEqual([archived, live, purging].sort());
    rmSync(path, { recursive: true });
    cpSync(aside, path);
    await second.clock.advance(2_000);
    await waitFor(
      () => said('the lineage index was read after the boot could not') === 1,
      'the index is read in the background',
    );
    await second.settle();
    // Reconciled once: the archived and the half-purged ferret left memory; the live one stayed. The database is untouched.
    expect(await listed()).toEqual([live]);
    // Read now: the archived ferret is named (the half-purged one is not), and the database is untouched.
    expect(archivedFerrets()).toEqual([archived as FerretId]);
    expect(snapshot()).toEqual(before);
    // The purge pass now runs: it finds the half-done purge by its tombstone FIRST (then the archived ferret, which is merely
    // old enough), and finishes the half-done one.
    const due = await second.retention.due('ferret', 'delete', FAR, 10);
    expect(due.map(each => each.id)).toEqual([purging, archived]);
    // ...and finishes it: the tombstone was only ever read, so the pass takes the ferret through its lane, removes its files and
    // commits `purge: done`. The archived ferret is untouched.
    expect(await second.retention.remove('ferret', purging)).toEqual({ done: true });
    const after = snapshot();
    const rowOf = (name: string) =>
      after.lineage.find(row => (row as { id: string }).id === name) as { archived: number };
    expect(rowOf(purging).archived).toBe(3);
    expect(rowOf(archived).archived).toBe(1);
    expect(after.info).toEqual(before.info);
    expect([...second.state('ferrets').files.keys()].filter(path => path.includes(purging))).toEqual([]);
    expect([...second.state('ferrets').files.keys()].filter(path => path.includes(archived)).length).toBeGreaterThan(0);
    expect(said('the lineage index was read after the boot could not')).toBe(1);
    await second.stop();
  });
});

describe('the background read of the lineage database, when the daemon stops', () => {
  test('a daemon that stops while the index is still unreadable ends the read: nothing is reconciled afterwards', async () => {
    const first = await boot();
    await start(first, '/work/a');
    await first.settle();
    const path = databasePath();
    rmSync(path);
    rmSync(`${path}-wal`, { force: true });
    rmSync(`${path}-shm`, { force: true });
    mkdirSync(path);
    const second = await first.restart();
    await second.settle();
    const reads = () => second.logs.filter(each => each.message.includes('the lineage index was read after')).length;
    await second.stop();
    // The pending wait ends when the clock moves; the loop sees the stop and does not read again.
    await second.clock.advance(120_000);
    expect(reads()).toBe(0);
  });
});
