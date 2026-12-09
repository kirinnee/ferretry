import { describe, expect, test } from 'bun:test';
import type { ConfigFileStatus, ConfigPort } from '@ferretry/kernel/contract';
import { createLoopsApi, pageLimit } from '../../daemon/lib/api.ts';
import { Authority } from '../../daemon/lib/authority.ts';
import { Brake } from '../../daemon/lib/brake.ts';
import { Reconciler } from '../../daemon/lib/reconcile.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { type MemoryDb, memoryDb } from '../support/memory-db.ts';

const NOW = 1_800_000_000_000;
const VALID: ConfigFileStatus = { state: 'valid', inEffect: true, sentences: [] };
const BROKEN: ConfigFileStatus = { state: 'invalid', inEffect: false, sentences: ['a line is wrong'] };
const BROKEN_WITH_LAST_GOOD: ConfigFileStatus = { state: 'invalid', inEffect: true, sentences: ['a line is wrong'] };

/** A config port that says what each file's standing is, and counts every other read (the brake must make none). */
function config(standing: { machine?: ConfigFileStatus; project?: ConfigFileStatus } = {}) {
  const reads: string[] = [];
  const port = {
    fileState: (_def: unknown, name?: string) => {
      reads.push(`fileState:${name ?? 'file'}`);
      return (name === undefined ? standing.machine : standing.project) ?? VALID;
    },
    collection: () => {
      reads.push('collection');
      return new Map();
    },
    etag: async () => {
      reads.push('etag');
      return 'absent';
    },
  } as unknown as Pick<ConfigPort, 'collection' | 'etag' | 'fileState'>;
  return { port, reads };
}

const world = (standing?: Parameters<typeof config>[0]) => {
  const db = memoryDb(() => NOW);
  const store = new LoopsStore(db);
  const files = config(standing);
  const authority = new Authority({ parentOf: async () => undefined, isLiveRunFerret: async () => false });
  return {
    db,
    store,
    files,
    reconciler: new Reconciler(store, files.port, () => NOW),
    brake: new Brake(store, authority, () => NOW),
  };
};

describe('`halt --all`: the brake needs no YAML', () => {
  test('with the brake pulled nothing starts, and the gate read no config file at all', async () => {
    const w = world();
    await w.brake.pull({ kind: 'owner' }, 'r1');
    const gate = await w.reconciler.startGate('unfiled');
    expect(gate).toEqual({ open: false, reason: 'all loops are halted (by owner); `fy loop halt --clear` lifts it' });
    expect(w.files.reads).toEqual([]);
  });

  test('clearing it opens the gate again; a ferret can do neither', async () => {
    const w = world();
    await w.brake.pull({ kind: 'owner' }, 'r1');
    await expect(w.brake.clear({ kind: 'ferret', ferret: 'fy-a' }, 'r2')).rejects.toThrow('only the owner');
    await w.brake.clear({ kind: 'owner' }, 'r3');
    expect(await w.reconciler.startGate('unfiled')).toEqual({ open: true });
    await expect(w.brake.pull({ kind: 'ferret', ferret: 'fy-a' }, 'r4')).rejects.toThrow('only the owner');
  });

  test('the same request id pulls it once (a retry is the first answer)', async () => {
    const w = world();
    await w.brake.pull({ kind: 'owner' }, 'same');
    await w.brake.pull({ kind: 'owner' }, 'same');
    expect(w.db.rows<{ n: number }>('SELECT count(*) AS n FROM halt')[0]?.n).toBe(1);
  });
});

describe('§14 rule 2b: a file with no last-good version starts nothing there, and a row says why', () => {
  test('a project file that never checked closes the gate for that project only', async () => {
    const w = world({ project: BROKEN });
    const gate = await w.reconciler.startGate('unfiled');
    expect(gate.open).toBe(false);
    expect(gate.open === false && gate.reason).toContain('the loop settings of project unfiled does not check');
    expect(w.db.rows<{ scope: string }>('SELECT scope FROM blocks')).toEqual([{ scope: 'unfiled' }]);
  });

  test('the machine file that never checked closes every project', async () => {
    const w = world({ machine: BROKEN });
    expect((await w.reconciler.startGate('unfiled')).open).toBe(false);
    expect((await w.reconciler.startGate('7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10')).open).toBe(false);
    expect(w.db.rows<{ scope: string }>('SELECT scope FROM blocks')).toEqual([{ scope: 'machine' }]);
  });

  test('a broken file with a last good version in effect keeps starting (running work is never stopped by a bad file)', async () => {
    const w = world({ project: BROKEN_WITH_LAST_GOOD, machine: BROKEN_WITH_LAST_GOOD });
    expect(await w.reconciler.startGate('unfiled')).toEqual({ open: true });
    expect(w.db.rows('SELECT * FROM blocks')).toEqual([]);
  });

  test('a stale block row is cleared once the file checks again', async () => {
    const w = world({ project: VALID });
    w.db.exec("INSERT INTO blocks (scope, reason, since) VALUES ('unfiled', 'old', 1)");
    expect(await w.reconciler.startGate('unfiled')).toEqual({ open: true });
    expect(w.db.rows('SELECT * FROM blocks')).toEqual([]);
  });
});

describe('loops.sqlite: ids, keys and indexes', () => {
  test('a loop id is allocated by the insert (L1, L2, …) and never reused', () => {
    const w = world();
    const add = (slug: string) =>
      w.db.exec('INSERT INTO loops (slug, project, creator) VALUES (?, ?, ?)', [slug, 'unfiled', 'owner']);
    add('a');
    add('b');
    w.db.exec("DELETE FROM loops WHERE slug = 'b'");
    add('c');
    expect(w.db.rows<{ id: string; slug: string }>('SELECT id, slug FROM loops ORDER BY seq')).toEqual([
      { id: 'L1', slug: 'a' },
      { id: 'L3', slug: 'c' },
    ]);
  });

  test('a slug is unique and a state outside the vocabulary is refused by the table itself', () => {
    const w = world();
    w.db.exec("INSERT INTO loops (slug, project, creator) VALUES ('a', 'unfiled', 'owner')");
    expect(() => w.db.exec("INSERT INTO loops (slug, project, creator) VALUES ('a', 'unfiled', 'owner')")).toThrow();
    expect(() => w.db.exec("UPDATE loops SET state = 'sleeping' WHERE slug = 'a'")).toThrow();
  });

  test('a run is unique per (loop, trigger key, round, attempt) and per source event; many runs may have no source event', () => {
    const w = world();
    const run = (id: string, key: string, round: number, attempt: number, source: string | null) =>
      w.db.exec(
        "INSERT INTO runs (run_id, loop_id, project, trigger_key, round, attempt, source_event, state) VALUES (?, 'L1', 'unfiled', ?, ?, ?, ?, 'queued')",
        [id, key, round, attempt, source],
      );
    run('L1:r1', 'pr:1', 1, 1, 'e1');
    expect(() => run('L1:r2', 'pr:1', 1, 1, null)).toThrow();
    expect(() => run('L1:r3', 'pr:2', 1, 1, 'e1')).toThrow();
    run('L1:r4', 'pr:1', 1, 2, null);
    run('L1:r5', 'pr:1', 2, 1, null);
    expect(w.db.rows<{ n: number }>('SELECT count(*) AS n FROM runs')[0]?.n).toBe(3);
  });

  test.each([
    [
      'the loop list by project',
      'SELECT id FROM loops WHERE project = ? AND seq > ? ORDER BY seq LIMIT ?',
      ['p', 0, 25],
      'loops_project',
    ],
    ['a loop by id', 'SELECT id FROM loops WHERE id = ? LIMIT 1', ['L1'], 'loops_id'],
    ['a loop by slug', 'SELECT id FROM loops WHERE slug = ? LIMIT 1', ['a'], 'sqlite_autoindex_loops_1'],
    ['loops made by a ferret', 'SELECT count(*) FROM loops WHERE creator = ?', ['x'], 'loops_creator'],
    [
      "a loop's runs, newest first",
      'SELECT run_id FROM runs WHERE loop_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?',
      ['L1', 9, 25],
      'runs_loop_seq',
    ],
    ['a run by name', 'SELECT run_id FROM runs WHERE run_id = ? LIMIT 1', ['L1:r1'], 'sqlite_autoindex_runs_1'],
    [
      'the live run of a ferret',
      "SELECT 1 FROM runs WHERE ferret = ? AND loop_id = ? AND state IN ('starting','running') LIMIT 1",
      ['f', 'L1'],
      'runs_ferret',
    ],
    [
      'the runs alive now',
      "SELECT run_id FROM runs WHERE state IN ('queued','starting','running') LIMIT 500",
      [],
      'runs_live',
    ],
    [
      "a project's runs today",
      'SELECT count(*) FROM runs WHERE project = ? AND started_at >= ?',
      ['p', 0],
      'runs_project_started',
    ],
  ])('%s is an index search, never a table scan', (_name, sql, params, index) => {
    const w = world();
    const plan = w.db.rows<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params).map(row => row.detail);
    expect(plan.some(detail => detail.includes(index))).toBe(true);
    expect(plan.filter(detail => /^SCAN (loops|runs)\b/u.test(detail))).toEqual([]);
  });
});

describe('the LoopsApi', () => {
  const api = (db: MemoryDb) =>
    createLoopsApi(
      { list: async () => ({ rows: [], nextCursor: null }), show: async () => undefined },
      new LoopsStore(db),
      () => NOW,
    );
  const running = (db: MemoryDb, runId = 'L1:r1', ferret = 'fy-run') =>
    db.exec(
      "INSERT INTO runs (run_id, loop_id, project, trigger_key, round, state, ferret) VALUES (?, 'L1', 'unfiled', ?, 1, 'running', ?)",
      [runId, runId, ferret],
    );

  test("a run's own ferret reports once, while it runs", async () => {
    const db = memoryDb(() => NOW);
    running(db);
    const first = await api(db).report('fy-run' as never, 'L1:r1', 'changed', 'fixed it');
    expect(first.ok && [first.value.state, first.value.outcome, first.value.report]).toEqual([
      'done',
      'changed',
      'fixed it',
    ]);
    const second = await api(db).report('fy-run' as never, 'L1:r1', 'nothing', 'again');
    expect(second.ok).toBe(false);
    expect(!second.ok && second.error.code).toBe('forbidden');
  });

  test('another ferret, a run that is not running, an unknown run and a report over 4 KiB are refused', async () => {
    const db = memoryDb(() => NOW);
    running(db);
    db.exec(
      "INSERT INTO runs (run_id, loop_id, project, trigger_key, round, state, ferret) VALUES ('L1:r2', 'L1', 'unfiled', 'k2', 1, 'queued', 'fy-run')",
    );
    const refused = async (by: string, runId: string, text = 'x') => {
      const answer = await api(db).report(by as never, runId as never, 'changed', text);
      return answer.ok ? 'ok' : answer.error.code;
    };
    expect(await refused('fy-thief', 'L1:r1')).toBe('forbidden');
    expect(await refused('fy-run', 'L1:r2')).toBe('forbidden');
    expect(await refused('fy-run', 'L1:r9')).toBe('not-found');
    expect(await refused('fy-run', 'nonsense')).toBe('invalid');
    expect(await refused('fy-run', 'L1:r1', 'x'.repeat(4097))).toBe('invalid');
    expect(
      db.rows<{ outcome: string | null }>("SELECT outcome FROM runs WHERE run_id = 'L1:r1'")[0]?.outcome,
    ).toBeNull();
  });

  test('a page size is clamped to [1, 100]: a negative or zero limit never reaches SQLite as "no limit"', async () => {
    const db = memoryDb(() => NOW);
    for (let n = 1; n <= 5; n += 1) running(db, `L1:r${String(n)}`, `fy-${String(n)}`);
    expect(pageLimit(-1)).toBe(1);
    expect(pageLimit(0)).toBe(1);
    expect(pageLimit(2.9)).toBe(2);
    expect(pageLimit(100_000)).toBe(100);
    expect(pageLimit(undefined)).toBe(25);
    expect(pageLimit(Number.NaN)).toBe(25);
    expect((await api(db).runs('L1', { limit: -1 })).rows).toHaveLength(1);
    expect((await api(db).runs('L1', { limit: 0 })).rows).toHaveLength(1);
  });

  test('100 runs with 4 KiB reports page fine: the page leaves the reports out (a point read serves them)', async () => {
    const db = memoryDb(() => NOW);
    const report = 'r'.repeat(4096);
    for (let n = 1; n <= 100; n += 1)
      db.exec(
        "INSERT INTO runs (run_id, loop_id, project, trigger_key, round, state, ferret, outcome, report) VALUES (?, 'L1', 'unfiled', ?, 1, 'done', ?, 'changed', ?)",
        [`L1:r${String(n)}`, `k${String(n)}`, `fy-${String(n)}`, report],
      );
    const page = await api(db).runs('L1', { limit: 100 });
    expect(page.rows).toHaveLength(100);
    expect(page.rows.every(run => run.report === null)).toBe(true);
    // the report is still there, on the point read
    const stored = await new LoopsStore(db).run('L1:r7');
    expect(stored?.report).toBe(report);
  });

  test('runs page newest first by a keyset cursor', async () => {
    const db = memoryDb(() => NOW);
    for (let n = 1; n <= 5; n += 1) running(db, `L1:r${String(n)}`, `fy-${String(n)}`);
    const first = await api(db).runs('L1', { limit: 2 });
    expect(first.rows.map(run => run.runId)).toEqual(['L1:r5', 'L1:r4']);
    const second = await api(db).runs('L1', { limit: 2, cursor: first.nextCursor ?? '' });
    expect(second.rows.map(run => run.runId)).toEqual(['L1:r3', 'L1:r2']);
    const last = await api(db).runs('L1', { limit: 2, cursor: second.nextCursor ?? '' });
    expect(last.rows.map(run => run.runId)).toEqual(['L1:r1']);
    expect(last.nextCursor).toBeNull();
  });
});

describe('two things at once', () => {
  test('a report that loses the race to another report is refused as reported already', async () => {
    const store = {
      run: async () => ({ ferret: 'fy-run', state: 'running', outcome: null }),
      report: async () => false,
    } as unknown as LoopsStore;
    const api = createLoopsApi(
      { list: async () => ({ rows: [], nextCursor: null }), show: async () => undefined },
      store,
      () => NOW,
    );
    const answer = await api.report('fy-run' as never, 'L1:r1' as never, 'done', 'ok');
    expect(answer.ok).toBe(false);
    expect(answer.ok ? '' : answer.error.message).toBe('L1:r1 was reported already');
  });

  test('the sweep over loops whose file is gone goes on past the first 200 rows', async () => {
    const w = world();
    for (let n = 1; n <= 201; n += 1)
      w.db.exec("INSERT INTO loops (slug, project, state, creator) VALUES (?, 'unfiled', 'on', 'owner')", [
        `gone-${String(n)}`,
      ]);
    await w.reconciler.all();
    expect(w.db.rows<{ n: number }>("SELECT count(*) AS n FROM loops WHERE state = 'on'")[0]?.n).toBe(0);
  });
});
