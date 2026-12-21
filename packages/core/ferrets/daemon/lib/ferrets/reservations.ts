import type { Clock, WorkersPort } from '@ferretry/kernel/contract';
import { type WorkerDb, openWorkerDb } from '@ferretry/kernel/worker-db';
import { type Result, err, ok } from '@ferretry/std';
import { type FerretId, FerretIdSchema, ReservationsFile, type StartFailure } from '../../../contract/index.ts';

/**
 * A request id is only meaningful per PRINCIPAL (who asked: `http:<device | ferret | admin>` for the route, `plugin:<consumer>`
 * for the port): `requests` is keyed on (caller, request id) and the principal is the caller. Two more rows per request live
 * under caller names no principal can have (they hold a NUL): the daemon's own binding of the final start (`BIND`) and the mark
 * that its ferret was recorded (`SPAWNED`).
 */
const BIND = '\u0000bind';
const SPAWNED = '\u0000spawned';

export type ReserveFailure = { readonly code: 'digest-mismatch' } | StartFailure;

/** What a request id already says: the id it was given, the digest it was given for, and whether its ferret was ever recorded. */
export interface Reservation {
  readonly ferret: FerretId;
  readonly digest: string;
  readonly spawned: boolean;
}

/**
 * The durable reservations: the ferret id a start WILL have, kept before anything is spawned. Same principal, request id and
 * digest answers the same id (also after a crash); another digest is refused. Every call is deadline-bound and answers a typed
 * failure, never a stall (`kernel/worker-db`).
 */
export interface ReservationStore {
  /** The id for (`principal`, `requestId`): the reserved one on a replay, else `mint()` kept before this resolves. */
  reserve(
    principal: string,
    requestId: string,
    digest: string,
    mint: () => FerretId,
  ): Promise<Result<FerretId, ReserveFailure>>;
  /** What the principal's `requestId` holds, `undefined` when nothing; an unreadable store answers a failure (never "nothing"). */
  peek(principal: string, requestId: string): Promise<Result<Reservation | undefined, StartFailure>>;
  /** Binds the request id to the DAEMON's digest of the final start (request, origin, parent): another digest is `digest-mismatch`. */
  bind(principal: string, requestId: string, digest: string): Promise<Result<undefined, ReserveFailure>>;
  /** Marks that this request id's ferret has a record (idempotent): a replay with no record then means it was removed. */
  markSpawned(principal: string, requestId: string): Promise<Result<undefined, StartFailure>>;
  /** Every request id of this principal that starts with `prefix`, as `peek` would answer it. Read-only; an unreadable store answers a failure. */
  list(
    principal: string,
    prefix: string,
  ): Promise<Result<readonly (Reservation & { readonly requestId: string })[], StartFailure>>;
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

/** The store over a worker-db database (exported for its unit test only) (`reservations.worker.ts`). */
export function workerReservations(db: WorkerDb): ReservationStore {
  const stamp = async (caller: string, requestId: string, digest: string, result: string) =>
    await db.mutate({ request: { caller, requestId, digest, result }, statements: [] });
  return {
    reserve: async (principal, requestId, digest, mint) => {
      const answered = await stamp(principal, requestId, digest, JSON.stringify({ ferret: mint() }));
      if (!answered.ok)
        return err(answered.error.kind === 'conflict' ? { code: 'digest-mismatch' as const } : unavailable());
      const ferret = ferretOf(answered.value.result);
      return ferret === undefined ? err(unavailable()) : ok(ferret);
    },
    peek: async (principal, requestId) => {
      const rows = await db.read<{ readonly caller: string; readonly digest: string; readonly result: string }>(
        'SELECT caller, digest, result FROM requests WHERE request_id = ? AND caller IN (?, ?) LIMIT 2',
        [requestId, principal, principal + SPAWNED],
      );
      if (!rows.ok) return err(unavailable());
      const row = rows.value.find(each => each.caller === principal);
      const ferret = row === undefined ? undefined : ferretOf(row.result);
      if (row === undefined || ferret === undefined) return ok(undefined);
      return ok({ ferret, digest: row.digest, spawned: rows.value.some(each => each.caller === principal + SPAWNED) });
    },
    bind: async (principal, requestId, digest) => {
      const answered = await stamp(principal + BIND, requestId, digest, '{}');
      if (answered.ok) return ok(undefined);
      return err(answered.error.kind === 'conflict' ? { code: 'digest-mismatch' as const } : unavailable());
    },
    markSpawned: async (principal, requestId) => {
      const answered = await stamp(principal + SPAWNED, requestId, 'spawned', '{}');
      return answered.ok ? ok(undefined) : err(unavailable());
    },
    list: async (principal, prefix) => {
      // LIKE wildcards in the prefix are escaped: the prefix is a literal start.
      const pattern = `${prefix.replace(/[\\%_]/gu, match => `\\${match}`)}%`;
      const rows = await db.read<{
        readonly caller: string;
        readonly request_id: string;
        readonly digest: string;
        readonly result: string;
      }>(
        "SELECT caller, request_id, digest, result FROM requests WHERE caller IN (?, ?) AND request_id LIKE ? ESCAPE '\\'",
        [principal, principal + SPAWNED, pattern],
      );
      if (!rows.ok) return err(unavailable());
      const spawned = new Set(rows.value.filter(row => row.caller === principal + SPAWNED).map(row => row.request_id));
      return ok(
        rows.value.flatMap(row => {
          const ferret = row.caller === principal ? ferretOf(row.result) : undefined;
          return ferret === undefined
            ? []
            : [{ requestId: row.request_id, ferret, digest: row.digest, spawned: spawned.has(row.request_id) }];
        }),
      );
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
    reserve: async (principal, requestId, digest, mint) =>
      await through(store => store.reserve(principal, requestId, digest, mint)),
    peek: async (principal, requestId) =>
      (await through(store => store.peek(principal, requestId))) as Result<Reservation | undefined, StartFailure>,
    bind: async (principal, requestId, digest) => await through(store => store.bind(principal, requestId, digest)),
    markSpawned: async (principal, requestId) =>
      (await through(store => store.markSpawned(principal, requestId))) as Result<undefined, StartFailure>,
    list: async (principal, prefix) =>
      (await through(store => store.list(principal, prefix))) as Awaited<ReturnType<ReservationStore['list']>>,
    sweep: async () => {
      await (await open()).db.sweep();
    },
    stop: async () => {
      const held = opened === undefined ? undefined : await opened.catch(() => undefined);
      await held?.db.close();
    },
  };
}
