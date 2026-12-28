/**
 * The board's database, opened on first use. A daemon half is built synchronously ("async set-up belongs in a job"),
 * and booting must read no card, so the worker is started by the first call that needs it, once. An open that fails is
 * tried again within the call that asked, and then by the next one: a call whose open failed never reached the file, so
 * nothing is done twice. A DAMAGED file answers at once and is not tried in a loop. Nothing is wiped, and nothing waits on
 * a worker that never started.
 */
import type { Clock, StateFileDef, WorkersPort } from '@ferretry/kernel/contract';
import { type DbResult, type WorkerDb, openWorkerDb, StoreDamagedError } from '@ferretry/kernel/worker-db';
import { err, milliseconds } from '@ferretry/std';
import { BoardDbFile } from '../../../contract/board-db.ts';

/** The worker program, a module of this package: a compiled binary embeds it and resolves it by its file stem. */
export const BOARD_DB_WORKER_URL = new URL('./board-db.worker.ts', import.meta.url);

/** The part of the worker database the board's store uses. */
export type BoardDb = Pick<WorkerDb, 'read' | 'page' | 'mutate' | 'claim' | 'complete' | 'release' | 'changesSince'>;

export interface LazyBoardDb extends BoardDb {
  /** Closes the worker when it was ever opened. */
  close(): Promise<void>;
}

/** How long a damaged file is answered again without trying it again (a new worker each time). */
const DAMAGED_AGAIN_MS = 5_000;
/** How long any other failure is answered again once a call's tries are over: one that stays must not cost each call three workers. */
const FAILED_AGAIN_MS = 1_000;
/** The waits before an open that failed is tried again within one call: a busy computer needs a moment, not a refusal. */
const OPEN_AGAIN_MS = [100, 400] as const;
/** The same cause stands in the daemon's log at most this often: callers ask again and again. */
const TOLD_AGAIN_MS = 60_000;
/** No new try after this long: the call answers. */
const OPEN_CALL_MS = 2_000;

export function lazyBoardDb(ports: {
  readonly workers: WorkersPort;
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'sleep'>;
  /** Another database of the board, opened the same way; absent: the board's own. */
  readonly file?: { readonly url: URL; readonly def: StateFileDef };
}): LazyBoardDb {
  let opening: Promise<WorkerDb> | undefined;
  let refused: { readonly at: number; readonly forMs: number; readonly result: DbResult<never> } | undefined;
  let told: { readonly at: number; readonly words: string } | undefined;
  /** A person reads one fixed sentence when the file cannot be opened; why stands in the daemon's log, here. */
  const tell = (words: string): void => {
    const now = ports.clock.nowMs();
    if (told?.words === words && now >= told.at && now - told.at < TOLD_AGAIN_MS) return;
    told = { at: now, words };
    ports.workers.warn?.((ports.file?.def ?? BoardDbFile).name, `the file could not be opened: ${words}`);
  };
  const opened = async (): Promise<WorkerDb> => {
    const began = ports.clock.nowMs();
    for (let tried = 0; ; tried += 1) {
      try {
        return await openWorkerDb({
          workers: ports.workers,
          url: ports.file?.url ?? BOARD_DB_WORKER_URL,
          def: ports.file?.def ?? BoardDbFile,
          clock: ports.clock,
        });
      } catch (error) {
        const wait = OPEN_AGAIN_MS[tried];
        const over = wait === undefined || ports.clock.nowMs() - began + wait > OPEN_CALL_MS;
        if (over || error instanceof StoreDamagedError) throw error;
        await ports.clock.sleep(milliseconds(wait));
      }
    }
  };
  const open = async (): Promise<DbResult<WorkerDb>> => {
    if (refused !== undefined) {
      const age = ports.clock.nowMs() - refused.at;
      // Under zero: the computer's clock was set back, and the failure is over rather than kept for as long as that step.
      if (age >= 0 && age < refused.forMs) return refused.result;
    }
    // Every call that comes while an open runs waits for that one.
    const mine = opening ?? opened();
    opening = mine;
    try {
      const value = await mine;
      refused = undefined;
      return { ok: true, value };
    } catch (error) {
      // Only the open that failed: another call may have begun the next one already.
      if (opening === mine) opening = undefined;
      const damaged = error instanceof StoreDamagedError;
      const message = error instanceof Error ? error.message : String(error);
      tell(message);
      const result = err(
        damaged ? ({ kind: 'damaged', damage: error.damage } as const) : ({ kind: 'failed', message } as const),
      );
      refused = { at: ports.clock.nowMs(), forMs: damaged ? DAMAGED_AGAIN_MS : FAILED_AGAIN_MS, result };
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
