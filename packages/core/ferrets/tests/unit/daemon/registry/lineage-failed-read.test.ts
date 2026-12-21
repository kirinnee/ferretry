import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import type { DbResult, Mutation, WorkerDb } from '@ferretry/kernel/worker-db';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { FerretFiles, type FerretId, type FerretRecord } from '../../../../contract/index.ts';
import { T0 } from '../../../../contract/testing/index.ts';
import type { LineageRow } from '../../../../daemon/lib/registry/lineage-index.ts';
import { LINEAGE_SCHEMA } from '../../../../daemon/lib/registry/lineage-schema.ts';
import {
  LINEAGE_RETRY_CAP_MS,
  LINEAGE_RETRY_FIRST_MS,
  afterLineageReconcile,
  retryLineage,
} from '../../../../daemon/lib/registry/lineage-retry.ts';
import {
  durableLineage,
  gatedLineageReads,
  type LineageStore,
  workerLineageStore,
} from '../../../../daemon/lib/registry/lineage-store.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { lineagePage } from '../../../support/daemon/lineage-fakes.ts';
import { loadRoster } from '../../../../daemon/lib/registry/roster-load.ts';

/**
 * CORE-79: a boot whose lineage read FAILS never writes the lineage database. Since CORE-20b the database is the only record
 * of who is archived and of a purge tombstone, so a boot that wrote back "every ferret on disk is live" destroyed both.
 */

const id = (value: string): FerretId => value as FerretId;
const iso = (value: string): Instant => instantFromEpochMs(Date.parse(value));
const ENDED = Date.parse('2026-01-01T00:00:00.000Z');

const record = (name: string, over: Partial<FerretRecord> = {}): FerretRecord => ({
  format: 1,
  id: id(name),
  name,
  role: 'lead',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${name}`,
  state: 'stopped',
  createdAt: T0,
  stateAt: iso('2026-01-01T00:00:00.000Z'),
  ...over,
});

function disk(records: readonly FerretRecord[]) {
  return {
    list: async () => records.map(each => each.id as string),
    read: async (file: { readonly name: string }, name?: string) =>
      file === FerretFiles
        ? { ok: true, value: records.find(each => each.id === name) }
        : { ok: true, value: undefined },
  } as unknown as Pick<StatePort, 'read' | 'list'>;
}

/** The worker-db surface over a real sqlite file built from the real schema; its reads fail while `readsFail` is set. */
function sqliteDb() {
  const raw = new Database(':memory:');
  for (const statement of LINEAGE_SCHEMA) raw.run(statement);
  const state = {
    readsFail: false,
    reads: 0,
    writes: [] as string[],
    statements: [] as { readonly sql: string; readonly params: readonly unknown[] }[],
  };
  const db: Pick<WorkerDb, 'page' | 'mutate'> = {
    page: async <Row>(sql: string, params: readonly unknown[] = []) => {
      state.reads += 1;
      return state.readsFail
        ? ({ ok: false, error: { kind: 'timeout' } } as DbResult<readonly Row[]>)
        : ({ ok: true, value: raw.query(sql).all(...(params as never[])) as Row[] } as DbResult<readonly Row[]>);
    },
    mutate: async (mutation: Mutation) => {
      raw.transaction(() => {
        for (const statement of mutation.statements) {
          state.writes.push(statement.sql);
          state.statements.push({ sql: statement.sql, params: statement.params ?? [] });
          raw.query(statement.sql).run(...((statement.params ?? []) as never[]));
        }
      })();
      return { ok: true, value: { replayed: false, result: '{}', version: 1, statements: [] } } as never;
    },
  };
  /** Everything the lineage tables hold, as plain data, to compare before and after. */
  const snapshot = () => ({
    lineage: raw.query('SELECT * FROM lineage ORDER BY id').all(),
    archiveInfo: raw.query('SELECT * FROM archive_info ORDER BY id').all(),
  });
  return { raw, db, state, snapshot };
}

const archivedRow = (name: string): LineageRow => ({
  id: id(name),
  state: 'stopped',
  mode: 'auto',
  createdAtMs: 1,
  endedAtMs: ENDED,
  archived: true,
  archive: { archivedAtMs: ENDED + 5, name: `${name}-name`, lastSequence: 3, updatedAt: '2026-01-02T00:00:00.000Z' },
});
const purgingRow = (name: string): LineageRow => ({
  id: id(name),
  state: 'stopped',
  mode: 'auto',
  createdAtMs: 1,
  endedAtMs: ENDED,
  archived: true,
  purge: 'started',
});

/** A machine whose database holds one archived ferret and one half-purged ferret, both with their records still on disk. */
async function world() {
  const sql = sqliteDb();
  const store = workerLineageStore(sql.db, () => 0);
  await store.write([{ row: archivedRow('arch') }, { row: purgingRow('purging') }]);
  sql.state.writes.length = 0;
  sql.state.statements.length = 0;
  const durable = durableLineage(store, { after: () => () => undefined } as never, { warn: () => undefined });
  const registry = new FerretRegistry();
  const warned: string[] = [];
  const records = [record('arch'), record('purging'), record('live', { state: 'working' })];
  const boot = async () =>
    await loadRoster({
      state: disk(records),
      registry,
      store: store as Pick<LineageStore, 'page'>,
      attach: index => index.attach(durable.sink),
      hold: () => durable.hold(),
      log: { warn: message => void warned.push(message) },
    });
  const infos: string[] = [];
  /** The background read, with a sleep that records the wait and lets a test change what the database answers meanwhile. */
  const retry = async (
    roster: Awaited<ReturnType<typeof boot>>,
    options: {
      onSleep?: (waits: readonly number[]) => void;
      stopped?: (waits: readonly number[]) => boolean;
      afterReconcile?: (left: readonly FerretId[]) => void;
    } = {},
  ) => {
    const waits: number[] = [];
    const result = await retryLineage({
      store,
      registry,
      durable,
      seen: roster.seen,
      sleep: async ms => {
        waits.push(ms);
        options.onSleep?.(waits);
      },
      stopped: () => options.stopped?.(waits) ?? false,
      ...(options.afterReconcile === undefined ? {} : { afterReconcile: options.afterReconcile }),
      log: { warn: () => undefined, info: message => void infos.push(message) },
    });
    return { result, waits };
  };
  return { ...sql, store, durable, registry, warned, boot, retry, infos };
}

describe('a boot whose lineage read fails writes nothing to the lineage database', () => {
  test('the archived flag, its archive_info and a purge tombstone are exactly what they were, after the mirror flushes', async () => {
    const w = await world();
    const before = w.snapshot();
    expect(before.lineage).toHaveLength(2);
    expect(before.archiveInfo).toHaveLength(1);
    w.state.readsFail = true;
    w.state.writes.length = 0;
    const roster = await w.boot();
    await w.durable.flush();
    // The records on disk are still read (nothing says they are archived), but none of that reaches the database.
    expect(roster.indexed).toBe(0);
    expect(w.state.writes).toEqual([]);
    expect(w.snapshot()).toEqual(before);
  });

  test('while the index is unknown nothing is committable: flush says not committed, so no archive or purge is reported done', async () => {
    const w = await world();
    w.state.readsFail = true;
    await w.boot();
    expect(w.durable.known()).toBe(false);
    expect(await w.durable.flush()).toBe(false);
    // An archive or purge tombstone made now is held in memory only and never written.
    w.registry.lineage.setPurge(id('arch'), 'started');
    expect(await w.durable.flush()).toBe(false);
    expect(w.state.writes).toEqual([]);
  });

  test('fail closed: an id the index does not know is touched by nobody, not even itself; a ferret read from its own record is live', async () => {
    const w = await world();
    w.state.readsFail = true;
    await w.boot();
    // The declared residual: a ferret whose record is on disk is read and held live this run (nothing can say it is archived).
    expect(w.registry.lineage.mayTouch(id('live'), id('live'))).toBe(true);
    // An id with no row and no record is unknown: nobody may touch it, and nobody is its ancestor.
    expect(w.registry.lineage.mayTouch(id('ghost'), id('ghost'))).toBe(false);
    expect(w.registry.lineage.isAncestorOf(id('live'), id('ghost'))).toBe(false);
  });

  test('a good read still attaches the mirror and reads the archived ferret from the index, not from its record', async () => {
    const w = await world();
    const roster = await w.boot();
    expect(roster.lineageKnown).toBe(true);
    expect(w.durable.known()).toBe(true);
    expect(w.registry.lineage.isArchived(id('arch'))).toBe(true);
    expect(w.registry.lineage.isPurged(id('purging'))).toBe(true);
  });
});

const rowOf = (w: Awaited<ReturnType<typeof world>>, name: string) =>
  w.raw.query('SELECT id, archived FROM lineage WHERE id = ?').get(name) as { id: string; archived: number } | null;
const infoOf = (w: Awaited<ReturnType<typeof world>>, name: string) =>
  w.raw.query('SELECT id FROM archive_info WHERE id = ?').get(name);
const writesFor = (w: Awaited<ReturnType<typeof world>>, name: string) =>
  w.state.statements.filter(each => each.params[0] === name);

describe('the background read of an index the boot could not read (CORE-79)', () => {
  test('it waits 1 s, doubling to a 60 s cap, forever, and the daemon is not blocked: a read that works ends it', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    const { result, waits } = await w.retry(roster, {
      onSleep: made => {
        if (made.length === 9) w.state.readsFail = false;
      },
    });
    expect(result).toBe(true);
    expect(LINEAGE_RETRY_FIRST_MS).toBe(1_000);
    expect(LINEAGE_RETRY_CAP_MS).toBe(60_000);
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
    expect(w.infos).toHaveLength(1);
  });

  test('a read that fails PART-WAY or throws applies nothing to memory; only a whole read is applied', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    w.state.readsFail = false;
    const before = w.registry.lineage.size();
    let asked = 0;
    const page = (after: string | undefined, limit: number) => w.store.page(after, limit);
    const flaky: Pick<LineageStore, 'page'> = {
      page: async (after, limit) => {
        asked += 1;
        // try 1: the first page is fine and the second fails; try 2: it throws; try 3: whole.
        if (asked === 2) return { ok: false, error: { kind: 'timeout' } };
        if (asked === 3) throw new Error('worker gone');
        return await page(after, limit);
      },
    };
    const seenDuring: number[] = [];
    const result = await retryLineage({
      store: {
        page: async (after, limit) => {
          // a first page that is full forces a second read in the same try
          if (asked === 0) {
            asked += 1;
            return lineagePage(
              Array.from({ length: 1_000 }, (_, at) => archivedRow(`zz-${String(at).padStart(4, '0')}`)),
            );
          }
          return await flaky.page(after, limit);
        },
      },
      registry: w.registry,
      durable: w.durable,
      seen: roster.seen,
      sleep: async () => void seenDuring.push(w.registry.lineage.size()),
      stopped: () => false,
      log: { warn: () => undefined, info: () => undefined },
    });
    expect(result).toBe(true);
    // before the third sleep nothing from the failed tries is in memory
    expect(seenDuring.slice(0, 3)).toEqual([before, before, before]);
    expect(w.registry.lineage.has(id('zz-0000'))).toBe(false);
  });

  test('success reconciles once: the archived and half-purged ferrets leave memory, the database is NOT rewritten', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    // Today's residual: both are held live from their records until the index is read.
    expect(w.registry.get(id('arch'))).toBeDefined();
    const before = w.snapshot();
    w.state.readsFail = false;
    const { result } = await w.retry(roster);
    await w.durable.flush();
    expect(result).toBe(true);
    expect(w.durable.known()).toBe(true);
    expect(w.registry.get(id('arch'))).toBeUndefined();
    expect(w.registry.lineage.isArchived(id('arch'))).toBe(true);
    expect(w.registry.get(id('purging'))).toBeUndefined();
    expect(w.registry.lineage.isPurged(id('purging'))).toBe(true);
    expect(w.registry.get(id('live'))).toBeDefined();
    expect(w.snapshot().lineage.filter(each => (each as { id: string }).id !== 'live')).toEqual(before.lineage);
    expect(w.snapshot().archiveInfo).toEqual(before.archiveInfo);
    expect(writesFor(w, 'arch')).toEqual([]);
    expect(writesFor(w, 'purging')).toEqual([]);
  });

  test('ARCHIVED IN THE DATABASE, REVIVED IN MEMORY DURING THE OUTAGE: the revival is written back, and archive_info is cleared, exactly once', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    // A write brought the archived ferret back while the index was unreadable: its record is working now.
    w.registry.put(record('arch', { state: 'working' }));
    expect(w.state.statements).toEqual([]);
    expect(rowOf(w, 'arch')).toEqual({ id: 'arch', archived: 1 });
    expect(infoOf(w, 'arch')).not.toBeNull();
    w.state.readsFail = false;
    await w.retry(roster);
    expect(await w.durable.flush()).toBe(true);
    expect(rowOf(w, 'arch')).toEqual({ id: 'arch', archived: 0 });
    expect(infoOf(w, 'arch')).toBeNull();
    expect(w.registry.get(id('arch'))?.state).toBe('working');
    expect(w.registry.lineage.isArchived(id('arch'))).toBe(false);
    // Exactly one lineage upsert and one archive_info delete for it, and a second flush writes nothing.
    expect(writesFor(w, 'arch').map(each => each.sql.split(' ').slice(0, 5).join(' '))).toEqual([
      'INSERT OR REPLACE INTO lineage',
      'DELETE FROM archive_info WHERE id',
    ]);
    const count = w.state.statements.length;
    expect(await w.durable.flush()).toBe(true);
    expect(w.state.statements).toHaveLength(count);
    // The loop ended with the first whole read: the database was read twice in all (the failed boot, the one that worked).
    expect(w.state.reads).toBe(2);
  });

  test('ARCHIVED IN THE DATABASE, TOUCHED IN MEMORY AFTER IT WAS ARCHIVED and still stopped: memory wins, is written back, archive_info cleared exactly once', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    // A write during the outage moved the record (its stateAt is after the database's archivedAtMs) but left it stopped.
    w.registry.put(record('arch', { stateAt: iso('2026-01-03T00:00:00.000Z') }));
    w.state.readsFail = false;
    await w.retry(roster);
    expect(await w.durable.flush()).toBe(true);
    expect(w.registry.get(id('arch'))).toBeDefined();
    expect(w.registry.lineage.isArchived(id('arch'))).toBe(false);
    expect(rowOf(w, 'arch')).toEqual({ id: 'arch', archived: 0 });
    expect(infoOf(w, 'arch')).toBeNull();
    expect(writesFor(w, 'arch').map(each => each.sql.split(' ').slice(0, 5).join(' '))).toEqual([
      'INSERT OR REPLACE INTO lineage',
      'DELETE FROM archive_info WHERE id',
    ]);
    const count = w.state.statements.length;
    expect(await w.durable.flush()).toBe(true);
    expect(w.state.statements).toHaveLength(count);
  });

  test('ARCHIVED IN THE DATABASE, NOT TOUCHED SINCE (stateAt at or before archivedAtMs): the database wins, the record leaves memory, nothing is written', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    // Exactly at the archive instant is not "after" it.
    w.registry.put(record('arch', { stateAt: instantFromEpochMs(ENDED + 5) }));
    w.state.readsFail = false;
    await w.retry(roster);
    await w.durable.flush();
    expect(w.registry.get(id('arch'))).toBeUndefined();
    expect(w.registry.lineage.isArchived(id('arch'))).toBe(true);
    expect(rowOf(w, 'arch')).toEqual({ id: 'arch', archived: 1 });
    expect(infoOf(w, 'arch')).not.toBeNull();
    expect(writesFor(w, 'arch')).toEqual([]);
  });

  test('PURGE STARTED IN THE DATABASE, RESUMED IN MEMORY DURING THE OUTAGE: the tombstone wins, the running record stays held (evict refuses it) and the row is not rewritten', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    w.registry.put(record('purging', { state: 'working' }));
    w.state.readsFail = false;
    const left: FerretId[][] = [];
    await w.retry(roster, { afterReconcile: made => void left.push([...made]) });
    await w.durable.flush();
    expect(w.registry.lineage.isPurged(id('purging'))).toBe(true);
    expect(w.registry.get(id('purging'))?.state).toBe('working');
    expect(rowOf(w, 'purging')).toEqual({ id: 'purging', archived: 2 });
    expect(writesFor(w, 'purging')).toEqual([]);
    // Only what really left memory is reported: the running one did not.
    expect(left).toEqual([[id('arch')]]);
  });

  test('the hook after the reconcile is told which ferrets left memory, once; it is not called when the daemon stopped', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    w.state.readsFail = false;
    const left: FerretId[][] = [];
    await w.retry(roster, { stopped: () => true, afterReconcile: made => void left.push([...made]) });
    expect(left).toEqual([]);
    await w.retry(roster, { afterReconcile: made => void left.push([...made]) });
    expect(left).toEqual([[id('arch'), id('purging')]]);
  });

  test('a ferret started during the outage is written back; a row with no record is forgotten; a tombstone with no record is kept', async () => {
    const w = await world();
    await w.store.write([{ row: archivedRow('ghost') }, { row: purgingRow('tomb') }]);
    w.state.statements.length = 0;
    w.state.readsFail = true;
    const roster = await w.boot();
    w.registry.put(record('fresh', { state: 'working' }));
    w.state.readsFail = false;
    await w.retry(roster);
    await w.durable.flush();
    expect(rowOf(w, 'fresh')).toEqual({ id: 'fresh', archived: 0 });
    expect(rowOf(w, 'ghost')).toBeNull();
    expect(infoOf(w, 'ghost')).toBeNull();
    expect(rowOf(w, 'tomb')).toEqual({ id: 'tomb', archived: 2 });
  });

  test('a daemon that stops ends it: before the first read, and between a read and its reconcile', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    const first = await w.retry(roster, { stopped: () => true });
    expect(first.result).toBe(false);
    expect(w.durable.known()).toBe(false);
    w.state.readsFail = false;
    let checks = 0;
    const second = await w.retry(roster, { stopped: () => ++checks === 2 });
    expect(second.result).toBe(false);
    expect(w.durable.known()).toBe(false);
    expect(w.registry.lineage.isArchived(id('arch'))).toBe(false);
  });
});

describe('the passes that read the index wait for it', () => {
  const spy = () => {
    const calls: string[] = [];
    const store = {
      due: async () => {
        calls.push('due');
        return { ok: true as const, value: [] };
      },
      dueDelete: async () => {
        calls.push('dueDelete');
        return { ok: true as const, value: [] };
      },
    };
    return { calls, store };
  };

  test('while unknown both answer a typed failure and never reach the database', async () => {
    const { calls, store } = spy();
    let flushed = 0;
    const gated = gatedLineageReads(store, {
      known: () => false,
      flush: async () => {
        flushed += 1;
        return true;
      },
    });
    expect(await gated.due(1, 10)).toMatchObject({ ok: false, error: { kind: 'failed' } });
    expect(await gated.dueDelete(1, 10)).toMatchObject({ ok: false, error: { kind: 'failed' } });
    expect(calls).toEqual([]);
    expect(flushed).toBe(0);
  });

  test('once known they commit what memory holds, then ask the database', async () => {
    const { calls, store } = spy();
    const order: string[] = [];
    const gated = gatedLineageReads(
      {
        due: async () => {
          order.push('due');
          return await store.due();
        },
        dueDelete: async () => {
          order.push('dueDelete');
          return await store.dueDelete();
        },
      },
      {
        known: () => true,
        flush: async () => {
          order.push('flush');
          return true;
        },
      },
    );
    await gated.due(1, 10);
    await gated.dueDelete(1, 10);
    expect(order).toEqual(['flush', 'due', 'flush', 'dueDelete']);
    expect(calls).toEqual(['due', 'dueDelete']);
  });
});

describe('the background read never throws', () => {
  test('a fault inside it (here the wait itself) is said once and leaves the index unreconciled and the mirror held', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    const warned: string[] = [];
    const result = await retryLineage({
      store: w.store,
      registry: w.registry,
      durable: w.durable,
      seen: roster.seen,
      sleep: async () => {
        throw new Error('the clock broke');
      },
      stopped: () => false,
      log: { warn: message => void warned.push(message), info: () => undefined },
    });
    expect(result).toBe(false);
    expect(warned).toEqual([
      'the lineage index could not be read again; the archive and purge passes stay off until the next start',
    ]);
    expect(w.durable.known()).toBe(false);
  });

  test('a fault that is not an Error is said as text', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    const fields: unknown[] = [];
    await retryLineage({
      store: w.store,
      registry: w.registry,
      durable: w.durable,
      seen: roster.seen,
      sleep: async () => {
        throw 'plain text';
      },
      stopped: () => false,
      log: { warn: (_message, field) => void fields.push(field), info: () => undefined },
    });
    expect(fields).toEqual([{ error: 'plain text' }]);
  });
});

describe('stopping the daemon ends the background read at once', () => {
  test('an aborted wait ends the loop with no read and no warning, instead of at the next wake-up', async () => {
    const w = await world();
    w.state.readsFail = true;
    const roster = await w.boot();
    const readsBefore = w.state.reads;
    const controller = new AbortController();
    const warned: string[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const pending = retryLineage({
      store: w.store,
      registry: w.registry,
      durable: w.durable,
      seen: roster.seen,
      // a wait of an hour that only the signal can end, as `kernel.clock.sleep(ms, signal)` does
      sleep: async (_ms, signal) =>
        await new Promise<void>((_resolve, reject) => {
          signals.push(signal);
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      signal: controller.signal,
      stopped: () => controller.signal.aborted,
      log: { warn: message => void warned.push(message), info: () => undefined },
    });
    await Promise.resolve();
    controller.abort();
    expect(await pending).toBe(false);
    expect(signals).toEqual([controller.signal]);
    expect(warned).toEqual([]);
    expect(w.state.reads).toBe(readsBefore);
    expect(w.durable.known()).toBe(false);
  });
});

describe('after a reconcile the daemon does what the archive pass does for the ferrets it evicts', () => {
  test('the session store lets go of their index rows, and each is announced as archived, once', () => {
    const calls: string[] = [];
    const hook = afterLineageReconcile({
      dropArchivedRows: () => void calls.push('drop'),
      announce: ferret => void calls.push(`announce:${ferret}`),
    });
    hook([id('a'), id('b')]);
    expect(calls).toEqual(['drop', 'announce:a', 'announce:b']);
    calls.length = 0;
    hook([]);
    expect(calls).toEqual(['drop']);
  });
});
