import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqliteHandle, WorkersPort } from '@ferretry/kernel/contract';
import { bunWorkers, systemClock } from '@ferretry/kernel/host';
import { installSchema, openWorkerDb, schemaHash } from '@ferretry/kernel/worker-db';
import {
  LOOPS_STORE,
  LoopFileSchema,
  ProjectLoopSettingsSchema,
  effectiveLimits,
  DEFAULT_MACHINE_LOOP_CEILING,
} from '../../contract/index.ts';
import { LOOPS_SCHEMA } from '../../daemon/lib/schema.ts';
import { MoneyStore } from '../../daemon/lib/rounds/money-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';

// Exact prefix/hash recorded by eeb5088d52. Editing an old statement fails this proof even if a fresh file opens.
const BASE_COUNT = 56;
const BASE_HASH = '8b8e911aaf9666045474b34210635f4d83cb0de5fd512f4e3cacc986a3466179';

test('the real worker appends money tables to a base-build file and keeps its loops, rounds and roles', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fy-money-old-'));
  const file = join(home, 'loops.sqlite');
  const old = new Database(file);
  const handle: SqliteHandle = {
    query: (sql, params = []) => old.query(sql).all(...(params as never[])) as never,
    run: (sql, params = []) => ({ changes: old.run(sql, params as never[]).changes }),
    transaction: work => old.transaction(work)(),
    close: () => old.close(),
  };
  const base = LOOPS_SCHEMA.slice(0, BASE_COUNT);
  expect(schemaHash(base)).toBe(BASE_HASH);
  installSchema(handle, base, 'loops.sqlite');
  old.run('PRAGMA user_version = 1');
  old.run("INSERT INTO loops (slug, project, creator) VALUES ('old-loop', 'unfiled', 'invented-lead')");
  old.run(
    "INSERT INTO round_runs (task, project, lead, state, config, started_at) VALUES ('F12', 'unfiled', 'invented-lead', 'active', ?, 1)",
    [JSON.stringify({ folder: '/work/example', runtimes: { builder: 'one', reviewers: ['two'] } })],
  );
  old.run(
    "INSERT INTO rounds (task, n, head_sha, state, started_at, spec_digest) VALUES ('F12', 1, 'abc', 'building', 1, '3:invented')",
  );
  old.run(
    "INSERT INTO round_roles (task, round, ferret, role, lead, started_at) VALUES ('F12', 1, 'invented-builder', 'builder', 'invented-lead', 1)",
  );
  old.run(
    "INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES ('invented', 'old-request', 'd', 'null', 1, 1)",
  );
  old.run("INSERT INTO outbox (effect_id, kind, payload) VALUES ('old-effect', 'invented', '{}')");
  const before = ['loops', 'round_runs', 'rounds', 'round_roles', 'requests', 'outbox'].map(table => ({
    table,
    rows: old.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
  }));
  old.close();
  const real = bunWorkers();
  const workers: WorkersPort = {
    start: (url, options) =>
      real.start(url, {
        ...options,
        workerData: { ferretryState: [{ file: LOOPS_STORE, path: file, label: 'loops.sqlite' }] },
      } as never),
  };
  const db = await openWorkerDb({
    workers,
    url: new URL('../../daemon/worker/loops-db.worker.ts', import.meta.url),
    def: LOOPS_STORE,
    clock: systemClock(),
  });
  try {
    let tables = await db.read<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
    const until = Date.now() + 10_000;
    while (!tables.ok && tables.error.kind === 'upgrading' && Date.now() < until) {
      await Bun.sleep(10);
      tables = await db.read("SELECT name FROM sqlite_master WHERE type = 'table'");
    }
    expect(tables.ok).toBe(true);
    if (!tables.ok) throw new Error(tables.error.kind);
    expect(tables.value.map(row => row.name)).toContain('round_money_members');
    for (const entry of before)
      expect(await db.read(`SELECT * FROM ${entry.table} ORDER BY 1, 2`)).toEqual({ ok: true, value: entry.rows });
    expect(await db.read('SELECT * FROM round_money_runs')).toEqual({ ok: true, value: [] });
    const money = new MoneyStore(new LoopsStore(db), db);
    await money.backfill();
    expect(await money.hasRunFor('F12', 3)).toBe('unknown');
    expect((await money.member('invented-builder'))?.task).toBe('F12');
    const rows = await db.read<{ slug: string; ferret: string }>(
      'SELECT l.slug, r.ferret FROM loops l CROSS JOIN round_roles r',
    );
    expect(rows).toEqual({ ok: true, value: [{ slug: 'old-loop', ferret: 'invented-builder' }] });
  } finally {
    await db.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('old loop and project settings with no money field keep their previous defaults', () => {
  const loop = LoopFileSchema.parse({
    project: 'unfiled',
    title: 'Old loop',
    goal: 'Keep working',
    runtime: 'one',
    brief: 'Do the work',
    on: { every: '0 9 * * 1-5' },
    tz: 'America/Los_Angeles',
    budget: { minutes: 30, runsPerDay: 8 },
    stop: { maxRuns: 5 },
    enabled: true,
  });
  const project = ProjectLoopSettingsSchema.parse({ run: { minutes: 30 } });
  expect(effectiveLimits(loop, project, DEFAULT_MACHINE_LOOP_CEILING).runUsd.value).toBe(3);
});
