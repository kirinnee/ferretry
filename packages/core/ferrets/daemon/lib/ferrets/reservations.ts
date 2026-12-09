import type { Clock, WorkersPort } from '@ferretry/kernel/contract';
import { type WorkerDb, openWorkerDb } from '@ferretry/kernel/worker-db';
import { type Result, err, ok } from '@ferretry/std';
import { type FerretId, FerretIdSchema, ReservationsFile, type StartFailure } from '../../../contract/index.ts';

/** The one caller name of every reservation: a request id is only meaningful per caller (`requests` is keyed on both). */
const CALLER = 'ferrets';

export type ReserveFailure = { readonly code: 'digest-mismatch' } | StartFailure;

/** What a request id already says: the id it was given and the digest it was given for. */
export interface Reservation {
  readonly ferret: FerretId;
  readonly digest: string;
}

/**
 * The durable reservations: the ferret id a start WILL have, kept before anything is spawned. Same request id and digest
 * answers the same id (also after a crash); another digest is refused. Every call is deadline-bound and answers a typed
 * failure, never a stall (`kernel/worker-db`).
 */
export interface ReservationStore {
  /** The id for `requestId`: the reserved one on a replay, else `mint()` kept before this resolves. */
  reserve(requestId: string, digest: string, mint: () => FerretId): Promise<Result<FerretId, ReserveFailure>>;
  /** What `requestId` holds, `undefined` when nothing; an unreadable store answers a failure (never "nothing"). */
  peek(requestId: string): Promise<Result<Reservation | undefined, StartFailure>>;
}

const unavailable = (): StartFailure => ({
  code: 'failed',
  reason: 'the start reservations could not be reached, so nothing was started: try again',
});

/** `JSON.parse` of a stored result: the id inside, or undefined when the row is not one of ours. */
const ferretOf = (stored: string): FerretId | undefined => {
  try {
    const parsed = FerretIdSchema.safeParse((JSON.parse(stored) as { ferret?: unknown }).ferret);
    return parsed.success ? (parsed.data as FerretId) : undefined;
  } catch {
    return undefined;
  }
};

/** The store over a worker-db database (`reservations.worker.ts`). */
function workerReservations(db: WorkerDb): ReservationStore {
  return {
    reserve: async (requestId, digest, mint) => {
      const candidate = mint();
      const answered = await db.mutate({
        request: { caller: CALLER, requestId, digest, result: JSON.stringify({ ferret: candidate }) },
        statements: [],
      });
      if (!answered.ok)
        return err(answered.error.kind === 'conflict' ? { code: 'digest-mismatch' as const } : unavailable());
      const ferret = ferretOf(answered.value.result);
      return ferret === undefined ? err(unavailable()) : ok(ferret);
    },
    peek: async requestId => {
      const rows = await db.read<{ readonly digest: string; readonly result: string }>(
        'SELECT digest, result FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
        [CALLER, requestId],
      );
      if (!rows.ok) return err(unavailable());
      const row = rows.value[0];
      const ferret = row === undefined ? undefined : ferretOf(row.result);
      return ok(row === undefined || ferret === undefined ? undefined : { ferret, digest: row.digest });
    },
  };
}

export interface ReservationsOptions {
  readonly workers: WorkersPort;
  readonly url: URL;
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'sleep'>;
}

/**
 * The reservations, opened on first use (a daemon that never starts a ferret with a request id never opens the file until
 * the daily sweep job asks). An open that failed is tried again by the next call. `sweep` removes rows older than 7 days.
 */
export function lazyReservations(
  options: ReservationsOptions,
): ReservationStore & { readonly stop: () => Promise<void>; readonly sweep: () => Promise<void> } {
  let opened: Promise<{ readonly store: ReservationStore; readonly db: WorkerDb }> | undefined;
  const open = async () => {
    opened ??= openWorkerDb({ workers: options.workers, url: options.url, def: ReservationsFile, clock: options.clock })
      .then(db => ({ db, store: workerReservations(db) }))
      .catch((error: unknown) => {
        opened = undefined;
        throw error;
      });
    return await opened;
  };
  const through = async <T>(use: (store: ReservationStore) => Promise<Result<T, ReserveFailure>>) => {
    try {
      return await use((await open()).store);
    } catch {
      return err(unavailable());
    }
  };
  return {
    reserve: async (requestId, digest, mint) => await through(store => store.reserve(requestId, digest, mint)),
    peek: async requestId =>
      (await through(store => store.peek(requestId))) as Result<Reservation | undefined, StartFailure>,
    sweep: async () => {
      await (await open()).db.sweep();
    },
    stop: async () => {
      const held = opened === undefined ? undefined : await opened.catch(() => undefined);
      await held?.db.close();
    },
  };
}
