/**
 * `@ferretry/kernel/worker-db`: one SQLite file per plugin, opened on a worker thread. The main thread posts messages
 * and decodes answers; every call has a deadline and a result cap, the queue is bounded, sweeps are chunked, and
 * every store gets the same three tables: `requests` (exactly once), `outbox` (leased effects) and `changes` (deltas).
 * Daemon halves and tests only (`kernel-worker` area).
 */
export { StoreDamagedError } from '../host/state/errors.ts';
export { type CallOptions, type MainSlice, type OpenWorkerDbOptions, type WorkerDb, openWorkerDb } from './client.ts';
export {
  type ChangeMark,
  type ChangeRow,
  type ChangesAnswer,
  DB_LIMITS,
  type DbFailure,
  type DbResult,
  type LeasedEffect,
  type Mutation,
  type MutationAnswer,
  type OutboxEffect,
  type RequestStamp,
  type Statement,
} from './protocol.ts';
export { STANDARD_SCHEMA } from './schema.ts';
export { type ServeOptions, serveWorkerDb } from './serve.ts';
