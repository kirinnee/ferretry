/**
 * The board's database, opened on first use. A daemon half is built synchronously ("async set-up belongs in a job"),
 * and booting must read no card, so the worker is started by the first call that needs it, once. An open that fails is
 * tried again within the call that asked, and then by the next one: a call whose open failed never reached the file, so
 * nothing is done twice. A DAMAGED file answers at once and is not tried in a loop. Nothing is wiped, and nothing waits on
 * a worker that never started.
 */
import type { Clock, StateFileDef, WorkersPort } from '@ferretry/kernel/contract';
import {
  type CallOptions,
  DB_LIMITS,
  type DbFailure,
  type DbResult,
  type Mutation,
  type MutationAnswer,
  openWorkerDb,
  StoreDamagedError,
  type WorkerDb,
} from '@ferretry/kernel/worker-db';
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
/**
 * How long a write may take in all while the thread is silent, counted from the first call that got no answer, and shared by every write: they stand
 * in a row behind one lock, so a wait of its own for each would add up. A silent thread is replaced after 10 s, and after 17 s when it is stuck
 * fast: that one does not fit. It must stay under the 20 s after which the app itself gives a machine up.
 */
export const SILENT_WRITE_MS = 15_000;
/** The rest between two tries of one call, and the longest rest here: the tests' clock lets a rest up to this long end by itself. */
export const WRITE_AGAIN_MS = 500;
/** What a write is refused with when it certainly was not made. Anything else, after a try without an answer, leaves it open. */
const NOT_MADE: ReadonlySet<DbFailure['kind']> = new Set(['stale', 'conflict', 'caller-full', 'too-large', 'damaged']);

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
  /** Since when the thread has given no answer; absent while it answers. */
  let silentSince: number | undefined;
  /** The thread answered (a value, or a refusal that it alone can give): the silence is over. */
  const heard = <T>(answer: DbResult<T>): DbResult<T> => {
    if (answer.ok || NOT_MADE.has(answer.error.kind)) silentSince = undefined;
    return answer;
  };
  /** When a try last ran out: a silence that nobody asked about for longer than the wait is over, not carried on (a lid closed for hours). */
  let lastRanOutAt: number | undefined;
  /** Whether a read is the one that asks the thread again during this silence. */
  let prober = false;
  /** A try ran out (or found the queue full): the shared wait begins at the first of them, and begins anew when the last one is older than itself. */
  const silenceBegins = (began: number): void => {
    const now = ports.clock.nowMs();
    if (silentSince !== undefined && (lastRanOutAt === undefined || now - lastRanOutAt > SILENT_WRITE_MS))
      silentSince = undefined;
    silentSince = Math.min(silentSince ?? began, began);
    lastRanOutAt = now;
  };
  /** How much of the shared wait is left for a call that began at `began`. */
  const silentLeft = (began: number): number => {
    const now = ports.clock.nowMs();
    // The computer's clock was set back: the silence begins now rather than lasting for that step.
    if (silentSince !== undefined && silentSince > now) silentSince = now;
    return (silentSince ?? began) + SILENT_WRITE_MS - now;
  };
  /** An answer that says the thread did not answer in time, or had no place left for the call: neither says that anything was done. */
  const unanswered = (failure: DbFailure): boolean => failure.kind === 'timeout' || failure.kind === 'busy';
  /**
   * A read that got no answer is asked again for the same wait a write has, so the reads that stand before a save (the task, the comments) do not give
   * up after 2 s while the write behind them would have waited 15 s: a save refused at once with "cannot be read" was one of these. A read changes
   * nothing, so asking again is always safe. A call that waited out its time keeps its place in the thread's queue until the thread answers, and a
   * full queue refuses every call, a save too: so during a silence ONE read asks again, and the others wait to be told the thread is back. A call
   * that found the queue full was never sent, and is asked again like one that ran out.
   */
  const asked = async <T>(
    run: (options: CallOptions | undefined) => Promise<DbResult<T>>,
    options: CallOptions | undefined,
  ): Promise<DbResult<T>> => {
    const began = ports.clock.nowMs();
    const first = heard(await run(options));
    if (first.ok || !unanswered(first.error)) return first;
    silenceBegins(began);
    let unsure = first.error.kind === 'timeout';
    let probing = false;
    try {
      for (;;) {
        const left = silentLeft(began);
        if (left <= WRITE_AGAIN_MS) return unsure ? err({ kind: 'timeout' } as const) : first;
        await ports.clock.sleep(milliseconds(WRITE_AGAIN_MS));
        if (silentSince !== undefined && !probing) {
          if (prober) continue;
          prober = true;
          probing = true;
        }
        const again = heard(
          await run({
            ...options,
            deadlineMs: Math.min(options?.deadlineMs ?? DB_LIMITS.deadlineMs, left - WRITE_AGAIN_MS),
          }),
        );
        if (again.ok || !unanswered(again.error)) return again;
        if (again.error.kind === 'timeout') {
          unsure = true;
          lastRanOutAt = ports.clock.nowMs();
        }
      }
    } finally {
      if (probing) prober = false;
    }
  };
  /**
   * A write whose wait ran out may have been made: its answer is what is missing. So the very same write is sent again: its request id stands in the
   * file's own transaction, so it is made once. Found there WITH THIS WRITE'S OWN RESULT after our try without an answer, it is ours and told as made.
   * Any other is told as found, a first try's too: two writes of the board that moved from one version have the same id, and the other one may have
   * been made late by a thread that was stuck. (An answer found there names no statements: the design store then takes no loose file away, and
   * retention counts none moved; both do it at their next pass.) Still open when the time is over: `timeout`, which says that nobody knows. A try that
   * found the queue full was never sent: it is asked again, and the answer is `busy` (surely not made) only when no try ran out.
   */
  const written = async (mutation: Mutation, options?: CallOptions): Promise<DbResult<MutationAnswer>> => {
    const once = async (within?: number): Promise<DbResult<MutationAnswer>> => {
      const db = await open();
      if (!db.ok) return db;
      return heard(
        await db.value.mutate(mutation, within === undefined ? options : { ...options, deadlineMs: within }),
      );
    };
    const began = ports.clock.nowMs();
    const first = await once();
    if (first.ok || !unanswered(first.error)) return first;
    silenceBegins(began);
    let unsure = first.error.kind === 'timeout';
    for (;;) {
      const left = silentLeft(began);
      if (left <= WRITE_AGAIN_MS) return unsure ? err({ kind: 'timeout' } as const) : first;
      await ports.clock.sleep(milliseconds(WRITE_AGAIN_MS));
      const again = await once(Math.min(DB_LIMITS.deadlineMs, left - WRITE_AGAIN_MS));
      if (again.ok)
        return again.value.replayed && again.value.result === mutation.request.result
          ? { ok: true, value: { ...again.value, replayed: false } }
          : again;
      if (NOT_MADE.has(again.error.kind)) return again;
      if (again.error.kind === 'timeout') {
        unsure = true;
        lastRanOutAt = ports.clock.nowMs();
      }
    }
  };
  return {
    read: async (sql, params, options) => {
      const db = await open();
      return db.ok ? await asked(within => db.value.read(sql, params, within), options) : db;
    },
    page: async (sql, params, options) => {
      const db = await open();
      return db.ok ? await asked(within => db.value.page(sql, params, within), options) : db;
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
    mutate: written,
    close: async () => {
      const current = opening;
      opening = undefined;
      if (current !== undefined) await (await current.catch(() => undefined))?.close();
    },
  };
}
