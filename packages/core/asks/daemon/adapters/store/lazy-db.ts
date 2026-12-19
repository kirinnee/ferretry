/**
 * A daemon half is built synchronously and a worker database opens asynchronously, so the plugin builds its routes over THIS:
 * a `WorkerDb` whose every call waits for the open (it is begun at build and finished long before the first request) and
 * whose open failure is a typed `DbFailure` answered to every call — a damaged file says so, it is never read as empty.
 */
import { type DbResult, type SnapshotWorkerDb, StoreDamagedError } from '@ferretry/kernel/worker-db';
import { err } from '@ferretry/std';

const failed = <T>(error: unknown): DbResult<T> =>
  error instanceof StoreDamagedError
    ? err({ kind: 'damaged', damage: error.damage })
    : err({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });

export const lazyDb = (opening: Promise<SnapshotWorkerDb>): SnapshotWorkerDb => {
  const via =
    <A extends readonly unknown[], R>(call: (db: SnapshotWorkerDb, ...args: A) => Promise<DbResult<R>>) =>
    async (...args: A): Promise<DbResult<R>> => {
      try {
        return await call(await opening, ...args);
      } catch (error) {
        return failed(error);
      }
    };
  return {
    read: (sql, params, options) => via((db: SnapshotWorkerDb) => db.read(sql, params, options))() as never,
    page: (sql, params, options) => via((db: SnapshotWorkerDb) => db.page(sql, params, options))() as never,
    readTx: via((db, steps, options) => db.readTx(steps, options)),
    mutate: via((db, mutation, options) => db.mutate(mutation, options)),
    claim: via((db, limit, leaseMs, options) => db.claim(limit, leaseMs, options)),
    complete: via((db, effectId, token, options) => db.complete(effectId, token, options)),
    release: via((db, effectId, token, retryAt, options) => db.release(effectId, token, retryAt, options)),
    changesSince: via((db, since, limit, options) => db.changesSince(since, limit, options)),
    sweep: via(db => db.sweep()),
    inflight: () => 0,
    health: () => ({ state: 'restarting', restarts: 0, deadEffects: 0 }),
    close: async () => {
      await opening.then(
        db => db.close(),
        () => undefined,
      );
    },
  };
};
