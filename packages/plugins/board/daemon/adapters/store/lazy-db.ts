/**
 * The board's database, opened on first use. A daemon half is built synchronously ("async set-up belongs in a job"),
 * and booting must read no card, so the worker is started by the first call that needs it, once. A failed open (a
 * damaged file included) answers a typed failure to the call that asked and is tried again by the next one: nothing
 * is wiped, and nothing waits on a worker that never started.
 */
import type { Clock, WorkersPort } from '@ferretry/kernel/contract';
import { type DbResult, type WorkerDb, openWorkerDb, StoreDamagedError } from '@ferretry/kernel/worker-db';
import { err } from '@ferretry/std';
import { BoardDbFile } from '../../../contract/board-db.ts';

/** The worker program, a module of this package: a compiled binary embeds it and resolves it by its file stem. */
export const BOARD_DB_WORKER_URL = new URL('./board-db.worker.ts', import.meta.url);

/** The part of the worker database the board's store uses. */
export type BoardDb = Pick<WorkerDb, 'read' | 'mutate'>;

export interface LazyBoardDb extends BoardDb {
  /** Closes the worker when it was ever opened. */
  close(): Promise<void>;
}

export function lazyBoardDb(ports: {
  readonly workers: WorkersPort;
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'sleep'>;
}): LazyBoardDb {
  let opening: Promise<WorkerDb> | undefined;
  const open = async (): Promise<DbResult<WorkerDb>> => {
    opening ??= openWorkerDb({
      workers: ports.workers,
      url: BOARD_DB_WORKER_URL,
      def: BoardDbFile,
      clock: ports.clock,
    });
    try {
      return { ok: true, value: await opening };
    } catch (error) {
      opening = undefined;
      return err(
        error instanceof StoreDamagedError
          ? { kind: 'damaged', damage: error.damage }
          : { kind: 'failed', message: error instanceof Error ? error.message : String(error) },
      );
    }
  };
  return {
    read: async (sql, params, options) => {
      const db = await open();
      return db.ok ? await db.value.read(sql, params, options) : db;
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
