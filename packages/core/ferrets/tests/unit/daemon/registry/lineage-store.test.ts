import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { DbResult, Mutation, WorkerDb } from '@ferretry/kernel/worker-db';
import type { FerretId } from '../../../../contract/index.ts';
import { LineageIndex, type LineageRow } from '../../../../daemon/lib/registry/lineage-index.ts';
import { LINEAGE_SCHEMA } from '../../../../daemon/lib/registry/lineage-schema.ts';
import {
  durableLineage,
  LINEAGE_PAGE,
  type LineageChange,
  lazyLineageStore,
  loadLineage,
  revivalAnnouncer,
  workerLineageStore,
} from '../../../../daemon/lib/registry/lineage-store.ts';

const id = (value: string): FerretId => value as FerretId;
/** A page the way the store answers it: SQL fetched every row, all of them decoded. */
const whole = (rows: readonly LineageRow[]) => ({
  ok: true as const,
  value: { rows, fetched: rows.length, ...(rows.length === 0 ? {} : { last: rows[rows.length - 1]!.id }) },
});
const row = (ferret: string, over: Partial<LineageRow> = {}): LineageRow => ({
  id: id(ferret),
  state: 'stopped',
  mode: 'auto',
  createdAtMs: 1,
  endedAtMs: 1_000,
  archived: false,
  ...over,
});

/** The worker-db surface the store uses, over a real sqlite file built from the real schema (a thread-free double). */
function sqliteDb(): Pick<WorkerDb, 'page' | 'mutate'> & { readonly raw: Database; readonly pages: number[] } {
  const raw = new Database(':memory:');
  for (const statement of LINEAGE_SCHEMA) raw.run(statement);
  const pages: number[] = [];
  return {
    raw,
    pages,
    page: async <Row>(sql: string, params: readonly unknown[] = []) => {
      const rows = raw.query(sql).all(...(params as never[])) as Row[];
      pages.push(rows.length);
      return { ok: true, value: rows } as DbResult<readonly Row[]>;
    },
    mutate: async (mutation: Mutation) => {
      raw.transaction(() => {
        for (const statement of mutation.statements)
          raw.query(statement.sql).run(...((statement.params ?? []) as never[]));
      })();
      return { ok: true, value: { replayed: false, result: '{}', version: 1, statements: [] } } as never;
    },
  };
}

describe('the lineage store over its sqlite table', () => {
  test('a row written is read back whole, and a removal removes it', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    const written = row('a', { parent: id('lead'), archived: true });
    await store.write([{ row: written }, { row: row('b') }]);
    const page = await store.page(undefined, 10);
    expect(page.ok && page.value.rows).toEqual([written, row('b')]);
    await store.write([{ remove: id('a') }]);
    const after = await store.page(undefined, 10);
    expect(after.ok && after.value.rows.map(each => each.id)).toEqual([id('b')]);
  });

  test('an archived row keeps what it kept: when, name, the config times and the position, and drops it with the flag', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    const archive = {
      archivedAtMs: 5_000,
      name: 'oak',
      configTimes: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
      lastSequence: 7,
      updatedAt: '2026-01-03T00:00:00.000Z',
    };
    const written = row('a', { archived: true, archive });
    await store.write([{ row: written }]);
    const page = await store.page(undefined, 10);
    expect(page.ok && page.value.rows).toEqual([written]);
    // The bare minimum (no name, no config times, no updatedAt) reads back bare too.
    await store.write([{ row: row('b', { archived: true, archive: { archivedAtMs: 6_000, lastSequence: 0 } }) }]);
    const bare = await store.page('a', 10);
    expect(bare.ok && bare.value.rows[0]?.archive).toEqual({ archivedAtMs: 6_000, lastSequence: 0 });
    // A revive (the flag off) leaves no archive_info row behind.
    await store.write([{ row: row('a') }]);
    expect(db.raw.query('SELECT count(*) AS n FROM archive_info WHERE id = ?').get('a')).toEqual({ n: 0 });
  });

  test('a row whose parent is not a ferret id is DROPPED (unknown: touched by nobody), never read as a lead', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    await store.write([{ row: row('good', { parent: id('lead') }) }, { row: row('bad', { parent: id('x') }) }]);
    db.raw.run("UPDATE lineage SET parent = 'not a ferret id!' WHERE id = 'bad'");
    const page = await store.page(undefined, 10);
    expect(page.ok && page.value.rows.map(each => each.id)).toEqual([id('good')]);
    // The dropped row still counts as fetched, and the cursor is the last row SQL returned.
    expect(page.ok && [page.value.fetched, page.value.last]).toEqual([2, 'good']);
    const index = new LineageIndex();
    await loadLineage(store, index);
    expect(index.has(id('bad'))).toBe(false);
    expect(index.mayTouch(id('lead'), id('bad'))).toBe(false);
  });

  test('due is ONE index range: autonomous, stopped, not archived, ended by the cutoff, oldest first, keyset-paged', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    await store.write(
      [
        row('c', { endedAtMs: 3_000 }),
        row('a', { endedAtMs: 1_000 }),
        row('b', { endedAtMs: 1_000 }),
        row('human', { mode: 'interactive', endedAtMs: 500 }),
        row('running', { state: 'working', endedAtMs: undefined }),
        row('gone', { archived: true, endedAtMs: 100 }),
        row('late', { endedAtMs: 9_000 }),
      ].map(each => ({ row: each })),
    );
    const first = await store.due(5_000, 2);
    expect(first.ok && first.value.map(each => each.id)).toEqual([id('a'), id('b')]);
    const second = await store.due(5_000, 2, { endedAtMs: 1_000, id: 'b' });
    expect(second.ok && second.value.map(each => each.id)).toEqual([id('c')]);
    const plan = db.raw
      .query(
        `EXPLAIN QUERY PLAN SELECT id FROM lineage WHERE archived = 0 AND mode = 'auto' AND state = 'stopped' AND ended_at <= ? ORDER BY ended_at, id LIMIT ?`,
      )
      .all(5_000, 2)
      .map(step => JSON.stringify(step))
      .join(' ');
    expect(plan).toContain('lineage_due');
    expect(plan).not.toContain('SCAN lineage');
  });

  test('the whole index loads by keyset pages, and stops at the end', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    const total = LINEAGE_PAGE * 2 + 300;
    const rows = Array.from({ length: total }, (_, at) => row(`f${String(at).padStart(6, '0')}`));
    for (let at = 0; at < rows.length; at += 500)
      await store.write(rows.slice(at, at + 500).map(each => ({ row: each })));
    db.pages.length = 0;
    const index = new LineageIndex();
    const loaded = await loadLineage(store, index);
    expect(loaded).toEqual({ ok: true, value: total });
    expect(index.size()).toBe(total);
    expect(db.pages).toEqual([LINEAGE_PAGE, LINEAGE_PAGE, 300]);
  });

  test('a feed that does not advance is not drained forever', async () => {
    const stuck = {
      page: async () => whole(Array.from({ length: LINEAGE_PAGE }, () => row('same'))),
    };
    const loaded = await loadLineage(stuck, new LineageIndex());
    expect(loaded.ok).toBe(true);
  });

  test('a malformed row that leaves a full page short is skipped with a warning: the load goes on past it, never ends there', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    const total = LINEAGE_PAGE + 100;
    const at = (n: number) => `f${String(n).padStart(6, '0')}`;
    for (let n = 0; n < total; n += 500)
      await store.write(Array.from({ length: Math.min(500, total - n) }, (_, k) => ({ row: row(at(n + k)) })));
    db.raw.run(`UPDATE lineage SET parent = 'not a ferret id!' WHERE id = '${at(3)}'`);
    db.pages.length = 0;
    const warned: string[] = [];
    const index = new LineageIndex();
    const loaded = await loadLineage(store, index, { log: { warn: message => void warned.push(message) } });
    expect(loaded).toEqual({ ok: true, value: total - 1 });
    expect(index.size()).toBe(total - 1);
    expect(index.has(id(at(3)))).toBe(false);
    expect(index.has(id(at(total - 1)))).toBe(true);
    expect(db.pages).toEqual([LINEAGE_PAGE, 100]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('malformed lineage');
  });

  test('a failed page is the caller’s to decide: nothing is loaded and no throw', async () => {
    const down = { page: async () => ({ ok: false, error: { kind: 'timeout' } }) as never };
    const index = new LineageIndex();
    expect((await loadLineage(down, index)).ok).toBe(false);
    expect(index.size()).toBe(0);
  });

  test('oversized pages shrink at the same cursor and retain the smaller size for later pages', async () => {
    const rows = Array.from({ length: 1_101 }, (_, at) => row(`f${String(at).padStart(6, '0')}`));
    const calls: [string | undefined, number][] = [];
    const store = {
      page: async (after: string | undefined, limit: number) => {
        calls.push([after, limit]);
        const max = after === undefined ? 500 : 100;
        return limit > max
          ? { ok: false as const, error: { kind: 'too-large' as const, bytes: 300_000, cap: 262_144 } }
          : whole(rows.filter(row => after === undefined || row.id > after).slice(0, limit));
      },
    };
    const index = new LineageIndex();
    expect(await loadLineage(store, index)).toEqual({ ok: true, value: rows.length });
    expect(index.size()).toBe(rows.length);
    expect(calls.slice(0, 6)).toEqual([
      [undefined, 1_000],
      [undefined, 500],
      ['f000499', 500],
      ['f000499', 250],
      ['f000499', 125],
      ['f000499', 62],
    ]);
    expect(calls.slice(6).every(([, limit]) => limit === 62)).toBe(true);
  });

  test('an oversized 50-row page follows the existing failure path with a bounded retry count', async () => {
    const failure = { ok: false as const, error: { kind: 'too-large' as const, bytes: 300_000, cap: 262_144 } };
    const sizes: number[] = [];
    const index = new LineageIndex();
    expect(
      await loadLineage(
        {
          page: async (_after, limit) => {
            sizes.push(limit);
            return failure;
          },
        },
        index,
      ),
    ).toEqual(failure);
    expect(sizes).toEqual([1_000, 500, 250, 125, 62, 50]);
    expect(index.size()).toBe(0);
  });

  test('a page can become oversized after its database upgrade finishes', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const index = new LineageIndex();
    const store = {
      page: async (_after: string | undefined, limit: number) => {
        calls++;
        if (calls === 1) return { ok: false as const, error: { kind: 'upgrading' as const } };
        if (limit > 500)
          return { ok: false as const, error: { kind: 'too-large' as const, bytes: 300_000, cap: 262_144 } };
        return whole([row('kept', { archived: true })]);
      },
    };
    expect(
      await loadLineage(store, index, {
        sleep: async ms => {
          sleeps.push(ms);
        },
      }),
    ).toEqual({ ok: true, value: 1 });
    expect(index.isArchived(id('kept'))).toBe(true);
    expect(sleeps).toEqual([500]);
    expect(calls).toBe(3);
  });
});

describe('a store that cannot answer', () => {
  test('a failed read is the caller’s typed failure, and the rows are never half-parsed', async () => {
    const down = { ok: false, error: { kind: 'timeout' } } as const;
    const store = workerLineageStore({ page: async () => down as never, mutate: async () => down as never }, () => 0);
    expect((await store.page(undefined, 10)).ok).toBe(false);
    expect((await store.due(1, 10)).ok).toBe(false);
  });

  test('the store opened lazily answers a typed failure for every call when its database cannot be opened', async () => {
    const lazy = lazyLineageStore({ workers: {} as never, url: new URL('file:///none'), clock: {} as never });
    expect((await lazy.page(undefined, 10)).ok).toBe(false);
    expect((await lazy.due(1, 10)).ok).toBe(false);
    expect((await lazy.write([])).ok).toBe(false);
    await expect(lazy.sweep()).rejects.toThrow();
    await lazy.stop();
  });

  test('loading stops at the page bound even when every page is full and advancing', async () => {
    let served = 0;
    const store = {
      page: async () => {
        const first = served;
        served += LINEAGE_PAGE;
        return whole(Array.from({ length: LINEAGE_PAGE }, (_, at) => row(`f${String(first + at).padStart(8, '0')}`)));
      },
    };
    const loaded = await loadLineage(store, new LineageIndex(), { maxPages: 2 });
    expect(loaded).toEqual({ ok: true, value: LINEAGE_PAGE * 2 });
  });

  describe('the store is still building a table appended by this release (CORE-78: it answers upgrading)', () => {
    const upgrading = { ok: false, error: { kind: 'upgrading' } } as const;
    const building = (answers: number, rows: readonly LineageRow[]) => {
      let asked = 0;
      return {
        asked: () => asked,
        page: async () => {
          asked += 1;
          return (asked <= answers ? upgrading : whole(rows)) as never;
        },
      };
    };

    test('a load waits for the build and then reads the whole index (an archived ferret is never read as live)', async () => {
      const store = building(3, [row('old', { archived: true })]);
      const slept: number[] = [];
      const warned: string[] = [];
      const index = new LineageIndex();
      const loaded = await loadLineage(store, index, {
        sleep: async ms => void slept.push(ms),
        log: { warn: message => void warned.push(message) },
      });
      expect(loaded).toEqual({ ok: true, value: 1 });
      expect(index.isArchived(id('old'))).toBe(true);
      expect(slept).toHaveLength(3);
      expect(warned).toHaveLength(1);
    });

    test('a build that never ends is waited for a bounded time, then it is the caller’s failure (not a hang)', async () => {
      const store = building(Number.POSITIVE_INFINITY, []);
      const slept: number[] = [];
      const loaded = await loadLineage(store, new LineageIndex(), { sleep: async ms => void slept.push(ms) });
      expect(loaded).toEqual({ ok: false, error: { kind: 'upgrading' } });
      expect(slept).toHaveLength(600);
    });

    test('with no sleep to wait on, upgrading is an ordinary failure at once', async () => {
      const store = building(1, []);
      expect((await loadLineage(store, new LineageIndex())).ok).toBe(false);
      expect(store.asked()).toBe(1);
    });

    test('the archive pass skips: due answers nothing, and an archive write stays pending and is tried again, never lost', async () => {
      const down = { ok: false, error: { kind: 'upgrading' } } as never;
      const store = workerLineageStore({ page: async () => down, mutate: async () => down }, () => 0);
      expect((await store.due(1, 10)).ok).toBe(false);
      const warned: string[] = [];
      const mirror = durableLineage(store, { after: () => () => undefined } as never, {
        warn: message => void warned.push(message),
      });
      mirror.sink.upsert(row('a', { archived: true }));
      expect(await mirror.flush()).toBe(false);
      expect(mirror.pending()).toBe(1);
      expect(warned).toHaveLength(1);
    });
  });

  test('a write that throws is a failed write: the change stays pending and nothing throws', async () => {
    const warned: string[] = [];
    const mirror = durableLineage(
      {
        write: async () => {
          throw new Error('worker gone');
        },
      },
      { after: () => () => undefined } as never,
      { warn: message => void warned.push(message) },
    );
    mirror.sink.upsert(row('a'));
    expect(await mirror.flush()).toBe(false);
    expect(mirror.pending()).toBe(1);
    expect(warned).toHaveLength(1);
  });
});

describe('the revival announcement waits for the committed row (N2)', () => {
  const quiet = { warn: () => undefined };

  test('announces only when the flush committed; a failed one warns once and the next commit announces it', async () => {
    let commit = false;
    const listeners: (() => void)[] = [];
    const announced: string[] = [];
    const warned: string[] = [];
    const announce = revivalAnnouncer({
      flush: async () => commit,
      onCommitted: listener => void listeners.push(listener),
      announce: (ferret, state) => announced.push(`${ferret} ${state}`),
      log: { warn: message => void warned.push(message) },
    });
    await announce(id('a'), 'stopped');
    await announce(id('b'), 'stopped');
    expect(announced).toEqual([]);
    expect(warned).toHaveLength(1);
    commit = true;
    for (const listener of listeners) listener();
    expect(announced.sort()).toEqual(['a stopped', 'b stopped']);
    // exactly once: a later commit announces nothing more
    for (const listener of listeners) listener();
    expect(announced).toHaveLength(2);
  });

  test('a committed flush announces at once', async () => {
    const announced: string[] = [];
    const announce = revivalAnnouncer({
      flush: async () => true,
      onCommitted: () => undefined,
      announce: ferret => announced.push(ferret),
      log: quiet,
    });
    await announce(id('a'), 'stopped');
    expect(announced).toEqual(['a']);
  });

  test('the durable mirror tells its listeners when a flush committed', async () => {
    let seen = 0;
    const mirror = durableLineage(
      { write: async () => ({ ok: true, value: {} }) as never },
      { after: () => () => undefined } as never,
      quiet,
    );
    mirror.onCommitted(() => {
      seen += 1;
    });
    mirror.sink.upsert(row('a'));
    await mirror.flush();
    expect(seen).toBeGreaterThan(0);
  });
});

describe('the durable mirror', () => {
  const clock = () => {
    const timers: (() => void)[] = [];
    return {
      timers,
      after: (_ms: unknown, fire: () => void) => {
        timers.push(fire);
        return () => undefined;
      },
    };
  };
  const log = { warn: () => undefined };

  test('changes to one ferret collapse to the newest, and a burst is ONE write', async () => {
    const writes: (readonly LineageChange[])[] = [];
    const timer = clock();
    const mirror = durableLineage(
      {
        write: async changes => {
          writes.push(changes);
          return { ok: true, value: {} } as never;
        },
      },
      timer as never,
      log,
    );
    mirror.sink.upsert(row('a'));
    mirror.sink.upsert(row('a', { archived: true }));
    mirror.sink.upsert(row('b'));
    mirror.sink.remove(id('b'));
    expect(writes).toHaveLength(0);
    expect(timer.timers).toHaveLength(1);
    await mirror.flush();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual([{ row: row('a', { archived: true }) }, { remove: id('b') }]);
    expect(mirror.pending()).toBe(0);
  });

  test('a failed write keeps the change and tries again later; nothing throws', async () => {
    let fail = true;
    const timer = clock();
    const mirror = durableLineage(
      { write: async () => (fail ? { ok: false, error: { kind: 'timeout' } } : { ok: true, value: {} }) as never },
      timer as never,
      log,
    );
    mirror.sink.upsert(row('a'));
    await mirror.flush();
    expect(mirror.pending()).toBe(1);
    expect(timer.timers.length).toBeGreaterThan(0);
    fail = false;
    await mirror.flush();
    expect(mirror.pending()).toBe(0);
  });

  test('a long backlog is written in bounded transactions', async () => {
    const sizes: number[] = [];
    const mirror = durableLineage(
      {
        write: async changes => {
          sizes.push(changes.length);
          return { ok: true, value: {} } as never;
        },
      },
      clock() as never,
      log,
    );
    for (let at = 0; at < 450; at += 1) mirror.sink.upsert(row(`f${at}`));
    await mirror.flush();
    expect(sizes).toEqual([100, 100, 100, 100, 50]);
  });
});

describe('the purge on the lineage store (CORE-20)', () => {
  test('purge started and done are written as 2 and 3, read back as the same row, and archived stays true', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    await store.write([
      { row: row('half', { archived: true, purge: 'started' }) },
      { row: row('done', { archived: true, purge: 'done' }) },
    ]);
    expect(db.raw.query('SELECT id, archived FROM lineage ORDER BY id').all()).toEqual([
      { id: 'done', archived: 3 },
      { id: 'half', archived: 2 },
    ]);
    const page = await store.page(undefined, 10);
    expect(page.ok && page.value.rows).toEqual([
      row('done', { archived: true, purge: 'done' }),
      row('half', { archived: true, purge: 'started' }),
    ]);
  });

  test('dueDelete lists begun purges first (any time), then archived ferrets by end time; purged and live ones are in neither', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    await store.write([
      { row: row('live', { endedAtMs: 100 }) },
      { row: row('arch-new', { endedAtMs: 9_000, archived: true }) },
      { row: row('arch-old', { endedAtMs: 100, archived: true }) },
      { row: row('half', { endedAtMs: 9_999, archived: true, purge: 'started' }) },
      { row: row('done', { endedAtMs: 100, archived: true, purge: 'done' }) },
      { row: row('chat', { endedAtMs: 100, archived: true, mode: 'interactive' }) },
    ]);
    const due = await store.dueDelete(1_000, 10);
    expect(due.ok && due.value.map(each => each.id)).toEqual([id('half'), id('arch-old')]);
    const limited = await store.dueDelete(1_000, 1);
    expect(limited.ok && limited.value.map(each => each.id)).toEqual([id('half')]);
    const everything = await store.dueDelete(10_000, 10);
    expect(everything.ok && everything.value.map(each => each.id)).toEqual([
      id('half'),
      id('arch-old'),
      id('arch-new'),
    ]);
  });

  test('a purged ferret costs the archive pass nothing: due (archive) never lists it', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    await store.write([
      { row: row('done', { endedAtMs: 100, archived: true, purge: 'done' }) },
      { row: row('live', { endedAtMs: 100 }) },
    ]);
    const due = await store.due(1_000, 10);
    expect(due.ok && due.value.map(each => each.id)).toEqual([id('live')]);
  });

  test('the index: setPurge keeps the row and its place in the lineage, and a purged ferret is never revived by setArchived', () => {
    const index = new LineageIndex();
    index.set(row('lead'));
    index.set(row('kid', { parent: id('lead'), archived: true }));
    expect(index.setPurge(id('kid'), 'started')).toBe(true);
    expect(index.isPurged(id('kid'))).toBe(true);
    expect(index.isArchived(id('kid'))).toBe(true);
    expect(index.setArchived(id('kid'), false)).toBe(false);
    expect(index.isArchived(id('kid'))).toBe(true);
    // The row stays: who started whom is unchanged, so the lead keeps its reach over the purged helper's id.
    expect(index.leadOf(id('kid'))).toBe(id('lead'));
    expect(index.mayTouch(id('lead'), id('kid'))).toBe(true);
    expect(index.setPurge(id('ghost'), 'done')).toBe(false);
    expect(index.dueForDelete(10_000, 10).map(each => each.id)).toEqual([id('kid')]);
    index.setPurge(id('kid'), 'done');
    expect(index.dueForDelete(10_000, 10)).toEqual([]);
  });
});

describe('what an archive keeps (archive_info, CORE-20b): the lineage database is the only archive record', () => {
  const kept = {
    archivedAtMs: 5_000,
    name: 'oak',
    configTimes: { createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z' },
    lastSequence: 12,
    updatedAt: '2026-11-03T00:00:00.000Z',
  };
  const infoRows = (db: ReturnType<typeof sqliteDb>) => db.raw.query('SELECT id FROM archive_info ORDER BY id').all();

  test('an archived row and what it kept are read back whole, from one page', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    const written = row('a', { archived: true, archive: kept });
    await store.write([{ row: written }, { row: row('b') }]);
    const page = await store.page(undefined, 10);
    expect(page.ok && page.value.rows).toEqual([written, row('b')]);
    expect(db.pages).toHaveLength(1);
  });

  test('the flag and its record are ONE transaction: one mutation holds both statements', async () => {
    const mutations: Mutation[] = [];
    const db = {
      page: async () => ({ ok: true, value: [] }) as never,
      mutate: async (mutation: Mutation) => {
        mutations.push(mutation);
        return { ok: true, value: {} } as never;
      },
    };
    await workerLineageStore(db as never, () => 0).write([{ row: row('a', { archived: true, archive: kept }) }]);
    expect(mutations).toHaveLength(1);
    expect(mutations[0]?.statements.map(statement => statement.sql.trim().split(/\s+/).slice(0, 5).join(' '))).toEqual([
      'INSERT OR REPLACE INTO lineage',
      'INSERT OR REPLACE INTO archive_info',
    ]);
  });

  test('a revive (the row written without the flag), a purge and a removal each take the record with them', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    await store.write([
      { row: row('revive', { archived: true, archive: kept }) },
      { row: row('purge', { archived: true, archive: kept }) },
      { row: row('gone', { archived: true, archive: kept }) },
      { row: row('stay', { archived: true, archive: kept }) },
    ]);
    expect(infoRows(db)).toHaveLength(4);
    await store.write([
      { row: row('revive') },
      { row: row('purge', { archived: true, purge: 'started' }) },
      { remove: id('gone') },
    ]);
    expect(infoRows(db)).toEqual([{ id: 'stay' }]);
  });

  test('a record with no archived flag is never written, and one with a purge mark is dropped', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    await store.write([
      { row: row('live', { archive: kept }) },
      { row: row('done', { archived: true, purge: 'done', archive: kept }) },
    ]);
    expect(infoRows(db)).toEqual([]);
  });

  test('the due queries never join the record: a due row carries no archive field', async () => {
    const db = sqliteDb();
    const store = workerLineageStore(db, () => 0);
    await store.write([{ row: row('a', { archived: true, archive: kept, endedAtMs: 100 }) }]);
    const due = await store.dueDelete(1_000, 10);
    expect(due.ok && due.value.map(each => each.archive)).toEqual([undefined]);
  });
});
