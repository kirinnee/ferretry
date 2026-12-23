/**
 * `@ferretry/kernel/worker-db`: one SQLite file per plugin, opened on a worker thread. The main thread posts messages
 * and decodes answers; every call has a deadline and a result cap, the queue is bounded, sweeps are chunked, the worker
 * is supervised (a dead or stuck one is reopened), and every store gets the same three tables: `requests` (exactly
 * once), `outbox` (leased effects with retry and a dead letter) and `changes` (deltas).
 * Daemon halves and tests only (`kernel-worker` area).
 */
export { StoreDamagedError } from '../host/state/errors.ts';
export {
  type CallOptions,
  type MainSlice,
  type OpenWorkerDbOptions,
  type SettlingWorkerDb,
  type SnapshotWorkerDb,
  type WorkerDb,
  openWorkerDb,
} from './client.ts';
export { requestDigest } from './digest.ts';
export { callerFull, dbFailureResponse } from './once.ts';
export { type EarlierSchema, installSchema, openSchema, schemaHash } from './ops.ts';
export { pinPluginSchema, type SchemaPin } from './schema-pin.ts';
export {
  type ChangeMark,
  type ChangeRow,
  type ChangesAnswer,
  type ClaimAnswer,
  DB_LIMITS,
  type DbFailure,
  type DbResult,
  type LeasedEffect,
  type Mutation,
  type MutationAnswer,
  type OutboxEffect,
  type ReadStep,
  type ReleaseAnswer,
  type RequestStamp,
  SELF_CALLER,
  type Statement,
  type StatementAnswer,
  type WorkerHealth,
} from './protocol.ts';
export { STANDARD_SCHEMA } from './schema.ts';
export { type LocalWorkerDb, type OpenLocalWorkerDbOptions, openLocalWorkerDb } from './local.ts';
export { type ServeOptions, serveWorkerDb, takeServed } from './serve.ts';
