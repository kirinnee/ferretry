/**
 * The board's database, opened on first use. A daemon half is built synchronously ("async set-up belongs in a job"),
 * and booting must read no card, so the worker is started by the first call that needs it, once. A failed open (a
 * damaged file included) answers a typed failure to the call that asked and is tried again by the next one: nothing
 * is wiped, and nothing waits on a worker that never started.
 */
import type { Clock, StateFileDef, WorkersPort } from '@ferretry/kernel/contract';
import { type DbResult, type WorkerDb, openWorkerDb, StoreDamagedError } from '@ferretry/kernel/worker-db';
import { err } from '@ferretry/std';
import { BoardDbFile } from '../../../contract/board-db.ts';

/** The worker program, a module of this package: a compiled binary embeds it and resolves it by its file stem. */
export const BOARD_DB_WORKER_URL = new URL('./board-db.worker.ts', import.meta.url);

/** The part of the worker database the board's store uses. */
export type BoardDb = Pick<WorkerDb, 'read' | 'page' | 'mutate' | 'claim' | 'complete' | 'release' | 'changesSince'>;

export interface LazyBoardDb extends BoardDb {
  /** Closes the worker when it was ever opened. */
  close(): Promise<void>;
}

/** How long a failed open is answered again without trying the file again. */
const RETRY_OPEN_MS = 5_000;

export function lazyBoardDb(ports: {
  readonly workers: WorkersPort;
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'sleep'>;
  /** Another database of the board, opened the same way; absent: the board's own. */
  readonly file?: { readonly url: URL; readonly def: StateFileDef };
}): LazyBoardDb {
  let opening: Promise<WorkerDb> | undefined;
  let failed: { readonly at: number; readonly result: DbResult<never> } | undefined;
  const open = async (): Promise<DbResult<WorkerDb>> => {
    // A failed open is remembered for a few seconds, so a damaged file is not re-opened (a new worker) on every call.
    if (failed !== undefined && ports.clock.nowMs() - failed.at < RETRY_OPEN_MS) return failed.result;
    opening ??= openWorkerDb({
      workers: ports.workers,
      url: ports.file?.url ?? BOARD_DB_WORKER_URL,
      def: ports.file?.def ?? BoardDbFile,
      clock: ports.clock,
    });
    try {
      const value = await opening;
      failed = undefined;
      return { ok: true, value };
    } catch (error) {
      opening = undefined;
      const result = err(
        error instanceof StoreDamagedError
          ? ({ kind: 'damaged', damage: error.damage } as const)
          : ({ kind: 'failed', message: error instanceof Error ? error.message : String(error) } as const),
      );
      failed = { at: ports.clock.nowMs(), result };
      return result;
    }
  };
  return {
    read: async (sql, params, options) => {
      const db = await open();
      return db.ok ? await db.value.read(sql, params, options) : db;
    },
    page: async (sql, params, options) => {
      const db = await open();
      return db.ok ? await db.value.page(sql, params, options) : db;
    },
    claim: async (limit, leaseMs, options) => {
      const db = await open();
      return db.ok ? await db.value.claim(limit, leaseMs, options) : db;
    },
    complete: async (effectId, leaseToken, options) => {
      const db = await open();
      return db.ok ? await db.value.complete(effectId, leaseToken, options) : db;
    },
    release: async (effectId, leaseToken, retryAt, options) => {
      const db = await open();
      return db.ok ? await db.value.release(effectId, leaseToken, retryAt, options) : db;
    },
    changesSince: async (since, limit, options) => {
      const db = await open();
      return db.ok ? await db.value.changesSince(since, limit, options) : db;
    },
    mutate: async (mutation, options) => {
      const db = await open();
      return db.ok ? await db.value.mutate(mutation, options) : db;
    },
    close: async () => {
      const current = opening;
      opening = undefined;
      if (current !== undefined) await (await current.catch(() => undefined))?.close();
    },
  };
}
