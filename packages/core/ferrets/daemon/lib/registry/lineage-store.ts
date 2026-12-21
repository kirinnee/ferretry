import type { Clock, Log, WorkersPort } from '@ferretry/kernel/contract';
import { type DbResult, type WorkerDb, SELF_CALLER, openWorkerDb, requestDigest } from '@ferretry/kernel/worker-db';
import { FerretIdSchema, type FerretId, type FerretState, LineageFile } from '../../../contract/index.ts';
import type { LineageMode, LineageRow, LineageSink } from './lineage-index.ts';
import { COLUMNS, type LineageChange, lineageStatements } from './lineage-statements.ts';

/** Initial page size; joined archive metadata can exceed the worker's answer cap, so reads shrink as needed. */
export const LINEAGE_PAGE = 1_000;
/** The most changes one flush sends (one transaction of at most twice as many statements); the rest follows in the next. */
const FLUSH_CHUNK = 100;
/** After a failed flush, the wait before the next try. */
const RETRY_MS = 5_000;
/** The pause after a change before it is written, so a burst becomes one transaction. */
const FLUSH_DELAY_MS = 250;

interface LineageDbRow {
  readonly id: string;
  readonly parent: string | null;
  readonly mode: string | null;
  readonly state: string;
  readonly created_at: number;
  readonly ended_at: number | null;
  readonly archived: number;
  /** The `archive_info` columns, present only on a page read (a left join); NULL for a ferret that is not archived. */
  readonly archived_at?: number | null;
  readonly name?: string | null;
  readonly config_created_at?: string | null;
  readonly config_updated_at?: string | null;
  readonly last_sequence?: number | null;
  readonly updated_at?: string | null;
}

/** The page read: each lineage row with what its archive kept (one join on the primary key, never a second query). */
const PAGE_COLUMNS = `l.id AS id, l.parent AS parent, l.mode AS mode, l.state AS state, l.created_at AS created_at,
  l.ended_at AS ended_at, l.archived AS archived, a.archived_at AS archived_at, a.name AS name,
  a.config_created_at AS config_created_at, a.config_updated_at AS config_updated_at, a.last_sequence AS last_sequence,
  a.updated_at AS updated_at`;

const rowOf = (row: LineageDbRow): LineageRow | undefined => {
  const id = FerretIdSchema.safeParse(row.id);
  if (!id.success) return undefined;
  const parent = row.parent === null ? undefined : FerretIdSchema.safeParse(row.parent);
  // FAIL CLOSED: a damaged parent must not turn a helper into a lead (that would change who may touch it). The whole row is
  // dropped: an unknown ferret is touched by nobody, and the boot reads that ferret's own record instead.
  if (parent !== undefined && !parent.success) return undefined;
  return {
    id: id.data as FerretId,
    ...(parent?.success === true ? { parent: parent.data as FerretId } : {}),
    ...(row.mode === 'auto' || row.mode === 'interactive' ? { mode: row.mode as LineageMode } : {}),
    state: row.state as FerretState,
    createdAtMs: row.created_at,
    ...(row.ended_at === null ? {} : { endedAtMs: row.ended_at }),
    archived: row.archived >= 1,
    ...(row.archived === 2 ? { purge: 'started' as const } : row.archived === 3 ? { purge: 'done' as const } : {}),
    ...(row.archived === 1 && row.archived_at !== undefined && row.archived_at !== null
      ? {
          archive: {
            archivedAtMs: row.archived_at,
            ...(row.name === undefined || row.name === null ? {} : { name: row.name }),
            ...(row.config_created_at === undefined ||
            row.config_created_at === null ||
            row.config_updated_at === undefined ||
            row.config_updated_at === null
              ? {}
              : { configTimes: { createdAt: row.config_created_at, updatedAt: row.config_updated_at } }),
            lastSequence: row.last_sequence ?? 0,
            ...(row.updated_at === undefined || row.updated_at === null ? {} : { updatedAt: row.updated_at }),
          },
        }
      : {}),
  };
};

/**
 * One page read. `fetched` and `last` describe what SQL returned, not what decoded: a malformed row is left out of `rows`
 * but still counts, so the end of the table is `fetched < limit` and the cursor moves past the bad row.
 */
export interface LineagePage {
  readonly rows: readonly LineageRow[];
  readonly fetched: number;
  /** The id of the last row SQL returned (the next cursor); absent on an empty page. */
  readonly last?: string;
}

/** What the lineage index reads and writes durably. A failure is a typed result, never a throw. */
export interface LineageStore {
  /** Up to `limit` rows with an id after `after`, in id order (keyset). */
  page(after: string | undefined, limit: number): Promise<DbResult<LineagePage>>;
  /**
   * Autonomous stopped ferrets not yet archived that ended at or before `cutoffMs`, oldest end first, after the keyset
   * position `after` (the last row of the page before). One index range, never a walk.
   */
  due(cutoffMs: number, limit: number, after?: LineageCursor): Promise<DbResult<readonly LineageRow[]>>;
  /**
   * What a purge can take: every purge begun and not finished (any time), then the ARCHIVED autonomous stopped ferrets that
   * ended at or before `cutoffMs`, oldest end first. Two index ranges (`archived = 2`, `archived = 1`), never a walk, and
   * a purged ferret (`archived = 3`) is in neither, so a long history of purges costs nothing here.
   */
  dueDelete(cutoffMs: number, limit: number): Promise<DbResult<readonly LineageRow[]>>;
  write(changes: readonly LineageChange[]): Promise<DbResult<unknown>>;
}

/** A position in the due order: the end time and id of the last row read. */
export interface LineageCursor {
  readonly endedAtMs: number;
  readonly id: string;
}

export type { LineageChange };

/** The store over a worker-db database (`lineage.worker.ts`); exported for its unit test. */
export function workerLineageStore(db: Pick<WorkerDb, 'page' | 'mutate'>, now: () => number): LineageStore {
  let sequence = 0;
  const epoch = now();
  const parse = (result: DbResult<readonly LineageDbRow[]>): DbResult<readonly LineageRow[]> =>
    result.ok
      ? { ok: true, value: result.value.flatMap(row => rowOf(row) ?? []) }
      : (result as DbResult<readonly LineageRow[]>);
  return {
    page: async (after, limit) => {
      const result = await db.page<LineageDbRow>(
        `SELECT ${PAGE_COLUMNS} FROM lineage l LEFT JOIN archive_info a ON a.id = l.id WHERE l.id > ? ORDER BY l.id LIMIT ?`,
        [after ?? '', limit],
      );
      if (!result.ok) return result as DbResult<LineagePage>;
      const last = result.value[result.value.length - 1]?.id;
      return {
        ok: true,
        value: {
          rows: result.value.flatMap(row => rowOf(row) ?? []),
          fetched: result.value.length,
          ...(last === undefined ? {} : { last }),
        },
      };
    },
    due: async (cutoffMs, limit, after) =>
      parse(
        await db.page<LineageDbRow>(
          `SELECT ${COLUMNS} FROM lineage WHERE archived = 0 AND mode = 'auto' AND state = 'stopped'
             AND ended_at <= ? AND (ended_at > ? OR (ended_at = ? AND id > ?)) ORDER BY ended_at, id LIMIT ?`,
          [cutoffMs, after?.endedAtMs ?? -1, after?.endedAtMs ?? -1, after?.id ?? '', limit],
        ),
      ),
    dueDelete: async (cutoffMs, limit) => {
      const started = parse(
        await db.page<LineageDbRow>(`SELECT ${COLUMNS} FROM lineage WHERE archived = 2 ORDER BY id LIMIT ?`, [limit]),
      );
      if (!started.ok || started.value.length >= limit) return started;
      const archived = parse(
        await db.page<LineageDbRow>(
          `SELECT ${COLUMNS} FROM lineage WHERE archived = 1 AND mode = 'auto' AND state = 'stopped'
             AND ended_at <= ? ORDER BY ended_at, id LIMIT ?`,
          [cutoffMs, limit - started.value.length],
        ),
      );
      return archived.ok ? { ok: true, value: [...started.value, ...archived.value] } : archived;
    },
    write: async changes => {
      // A request id is per caller and unique per write: an upsert is idempotent, so a replay would change nothing anyway.
      sequence += 1;
      const statements = lineageStatements(changes);
      return await db.mutate({
        request: {
          caller: SELF_CALLER,
          requestId: `lineage:${epoch}:${sequence}`,
          digest: requestDigest(statements),
          result: '{}',
        },
        statements,
      });
    },
  };
}

export interface LineageDurable {
  readonly sink: LineageSink;
  /** Writes everything pending now; answers whether it is COMMITTED (nothing pending afterwards). */
  flush(): Promise<boolean>;
  readonly pending: () => number;
  /** Runs `listener` every time a flush ends with everything committed (nothing pending). */
  onCommitted(listener: () => void): void;
  /**
   * The boot could not read the index (CORE-79): the database is UNKNOWN, so nothing may be written to it and nothing is
   * committed. While held, {@link flush} answers `false`, which is what stops an archive commit and a purge tombstone from
   * being reported done when they were never written.
   */
  hold(): void;
  /** The index was read and reconciled: writes flow again. */
  release(): void;
  /** Whether the index is known (not held). */
  known(): boolean;
}

/**
 * Announces that an archived ferret was revived, only AFTER the "not archived" row is committed. A flush that did not commit
 * warns once and keeps the announcement; the next commit (any flush that ends with nothing pending) sends it, exactly once.
 */
export function revivalAnnouncer(deps: {
  readonly flush: () => Promise<boolean>;
  readonly onCommitted: (listener: () => void) => void;
  readonly announce: (ferret: FerretId, state: FerretState) => void;
  readonly log: Pick<Log, 'warn'>;
}): (ferret: FerretId, state: FerretState) => Promise<void> {
  const waiting = new Map<FerretId, FerretState>();
  let warned = false;
  const drain = (): void => {
    warned = false;
    for (const [ferret, state] of [...waiting]) {
      waiting.delete(ferret);
      deps.announce(ferret, state);
    }
  };
  deps.onCommitted(() => {
    if (waiting.size > 0) drain();
  });
  return async (ferret, state) => {
    waiting.set(ferret, state);
    if (await deps.flush()) {
      if (waiting.size > 0) drain();
      return;
    }
    if (warned) return;
    warned = true;
    deps.log.warn('the lineage index could not commit a revival, so it is announced after the next commit', { ferret });
  };
}

/**
 * The write-through mirror: changes are collected per id (the newest wins), written in one transaction a moment later and
 * retried after a failure; the index never waits for it. A removal after an upsert replaces it, and the other way round.
 */
export function durableLineage(
  store: Pick<LineageStore, 'write'>,
  clock: Pick<Clock, 'after'>,
  log: Pick<Log, 'warn'>,
): LineageDurable {
  const pending = new Map<FerretId, LineageChange>();
  let held = false;
  const committed: (() => void)[] = [];
  let timer: (() => void) | undefined;
  let flushing: Promise<void> | undefined;
  const arm = (delayMs: number): void => {
    if (timer !== undefined || pending.size === 0) return;
    timer = clock.after(delayMs as never, () => {
      timer = undefined;
      void flush();
    });
  };
  const flush = async (): Promise<boolean> => {
    if (held) return false;
    const done = await write();
    if (done) for (const listener of committed) listener();
    return done;
  };
  const write = async (): Promise<boolean> => {
    // One write at a time: a caller that finds one in flight waits for it, then writes what is still pending.
    while (flushing !== undefined) await flushing;
    if (pending.size === 0) return true;
    const run: Promise<void> = (async () => {
      timer?.();
      timer = undefined;
      while (pending.size > 0) {
        const batch = [...pending].slice(0, FLUSH_CHUNK);
        const result = await store.write(batch.map(([, change]) => change)).catch(
          (error: unknown) =>
            ({
              ok: false,
              error: { kind: 'failed', message: error instanceof Error ? error.message : String(error) },
            }) as const,
        );
        if (!result.ok) {
          log.warn('the lineage index could not be written; trying again shortly', { error: result.error.kind });
          arm(RETRY_MS);
          return;
        }
        // A change made while the write was out stays pending (it replaced the entry).
        for (const [id, change] of batch) if (pending.get(id) === change) pending.delete(id);
      }
    })().finally(() => {
      if (flushing === run) flushing = undefined;
    });
    flushing = run;
    await run;
    return pending.size === 0;
  };
  return {
    sink: {
      upsert: row => {
        pending.set(row.id, { row });
        arm(FLUSH_DELAY_MS);
      },
      remove: id => {
        pending.set(id, { remove: id });
        arm(FLUSH_DELAY_MS);
      },
    },
    flush,
    pending: () => pending.size,
    onCommitted: listener => void committed.push(listener),
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      arm(FLUSH_DELAY_MS);
    },
    known: () => !held,
  };
}

/**
 * The index reads the archive and purge passes ask (`due`, `dueDelete`): what the memory holds is committed first, and while
 * the index is unknown (CORE-79) they answer a typed failure, so no pass runs on a database nobody has read. The retention
 * runner reads a failure as "nothing is due".
 */
export function gatedLineageReads(
  store: Pick<LineageStore, 'due' | 'dueDelete'>,
  durable: Pick<LineageDurable, 'flush' | 'known'>,
): Pick<LineageStore, 'due' | 'dueDelete'> {
  const unread = (): DbResult<readonly LineageRow[]> => ({
    ok: false,
    error: { kind: 'failed', message: 'the lineage index has not been read yet' },
  });
  return {
    due: async (cutoffMs, limit, after) => {
      if (!durable.known()) return unread();
      await durable.flush();
      return await store.due(cutoffMs, limit, after);
    },
    dueDelete: async (cutoffMs, limit) => {
      if (!durable.known()) return unread();
      await durable.flush();
      return await store.dueDelete(cutoffMs, limit);
    },
  };
}

export interface LazyLineageOptions {
  readonly workers: WorkersPort;
  readonly url: URL;
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'sleep'>;
}

/** The store, opened on first use; an open that failed answers a typed failure and is tried again by the next call. */
export function lazyLineageStore(options: LazyLineageOptions): LineageStore & {
  readonly stop: () => Promise<void>;
  readonly sweep: () => Promise<void>;
} {
  let opened: Promise<{ readonly store: LineageStore; readonly db: WorkerDb }> | undefined;
  const open = async () => {
    opened ??= openWorkerDb({ workers: options.workers, url: options.url, def: LineageFile, clock: options.clock })
      .then(db => ({ db, store: workerLineageStore(db, () => options.clock.nowMs()) }))
      .catch((error: unknown) => {
        opened = undefined;
        throw error;
      });
    return await opened;
  };
  const through = async <T>(use: (store: LineageStore) => Promise<DbResult<T>>): Promise<DbResult<T>> => {
    try {
      return await use((await open()).store);
    } catch (error) {
      return { ok: false, error: { kind: 'failed', message: error instanceof Error ? error.message : String(error) } };
    }
  };
  return {
    page: async (after, limit) => await through(store => store.page(after, limit)),
    due: async (cutoffMs, limit, after) => await through(store => store.due(cutoffMs, limit, after)),
    dueDelete: async (cutoffMs, limit) => await through(store => store.dueDelete(cutoffMs, limit)),
    write: async changes => await through(store => store.write(changes)),
    sweep: async () => {
      await (await open()).db.sweep();
    },
    stop: async () => {
      const held = opened === undefined ? undefined : await opened.catch(() => undefined);
      await held?.db.close();
    },
  };
}

/** How long a read waits for the store to finish building an appended table or index (CORE-78): 600 x 500 ms = 5 minutes. */
const UPGRADE_WAIT_MS = 500;
const UPGRADE_WAIT_TRIES = 600;

export interface LoadLineageOptions {
  readonly maxPages?: number;
  /**
   * The store answers `upgrading` while it builds an appended statement (a lineage file made before `archive_info` existed).
   * The index is the ONLY record of who is archived or purged, so a read that gave up then would let the boot hold an archived
   * or purged ferret as live: with a `sleep` the read waits for the build (bounded) instead.
   */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: Pick<Log, 'warn'>;
}

/**
 * Loads every row into `index` by keyset pages. NEVER spins: it stops at a page SQL returned short and at a page whose last id
 * does not move past the cursor (a feed that does not advance), and gives up on a failure (the caller decides what that
 * means). The end is read from the SQL row count, never the decoded one: a malformed row is skipped with a warning and the
 * cursor moves past it, so it can neither end the load early nor leave the healthy rows after it unread.
 */
export async function loadLineage(
  store: Pick<LineageStore, 'page'>,
  into: { load(rows: readonly LineageRow[]): void },
  options: LoadLineageOptions = {},
): Promise<DbResult<number>> {
  const maxPages = options.maxPages ?? 100_000;
  let after: string | undefined;
  let limit = LINEAGE_PAGE;
  let total = 0;
  let said = false;
  const readPage = async () => {
    let page = await store.page(after, limit);
    while (!page.ok && page.error.kind === 'too-large' && limit > 50) {
      limit = Math.max(50, Math.floor(limit / 2));
      page = await store.page(after, limit);
    }
    return page;
  };
  for (let pages = 0; pages < maxPages; pages += 1) {
    let page = await readPage();
    for (
      let waited = 0;
      !page.ok && page.error.kind === 'upgrading' && options.sleep !== undefined && waited < UPGRADE_WAIT_TRIES;
      waited += 1
    ) {
      if (!said) {
        said = true;
        options.log?.warn('the lineage index is still building a table added by this release; the boot waits for it');
      }
      await options.sleep(UPGRADE_WAIT_MS);
      page = await readPage();
    }
    if (!page.ok) return page;
    const { rows, fetched, last } = page.value;
    if (fetched === 0) return { ok: true, value: total };
    if (rows.length < fetched)
      options.log?.warn('skipped malformed lineage rows; the ferret records on disk are read instead', {
        skipped: fetched - rows.length,
        after,
      });
    into.load(rows);
    total += rows.length;
    if (fetched < limit || last === undefined || (after !== undefined && last <= after))
      return { ok: true, value: total };
    after = last;
  }
  return { ok: true, value: total };
}
