/**
 * The worker's end. A plugin's own worker module (its own file stem: embedded programs are keyed by stem) is one line:
 *
 *   serveWorkerDb({ def: MyStore, schema: [ 'CREATE TABLE …' ] });
 *
 * It opens the granted file with the kernel's own opener (`workerState`, so the format check, WAL, mode and the damage
 * path are the kernel's, never copied), builds the standard and the plugin's tables in an empty file, then answers one
 * message at a time. A file in another format is reported, once, as `damaged`; nothing here wipes or migrates it.
 */
import type { SqliteHandle, StateDamage, StateFileDef } from '../contract/index.ts';
import { StoreDamagedError } from '../host/state/errors.ts';
import { workerState } from '../worker.ts';
import { type DbFailure, OpFailure, type WireReply, type WireRequest } from './protocol.ts';
import { changesSince, claimOutbox, completeOutbox, installSchema, mutate, readRows, sweepChunk } from './ops.ts';

export interface ServeOptions {
  readonly def: StateFileDef;
  /** The grant's member name, for a collection file. */
  readonly name?: string;
  /** The plugin's own tables and indexes: built once, in an empty file, never altered. */
  readonly schema?: readonly string[];
}

function failureOf(error: unknown): DbFailure {
  if (error instanceof OpFailure) return error.failure;
  if (error instanceof StoreDamagedError) return { kind: 'damaged', damage: error.damage satisfies StateDamage };
  return { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
}

function run(db: SqliteHandle, request: WireRequest): unknown {
  switch (request.op) {
    case 'read':
      return readRows(db, request.sql, request.params, request.shape);
    case 'mutate':
      return mutate(db, request.at, request.mutation);
    case 'claim':
      return claimOutbox(db, request.at, request.limit, request.leaseMs);
    case 'complete':
      completeOutbox(db, request.effectId);
      return null;
    case 'changes':
      return changesSince(db, request.since, request.limit);
    case 'sweep':
      return sweepChunk(db, request.at);
  }
}

/** One request to one answer: never throws. */
function answerRequest(db: SqliteHandle, request: WireRequest): WireReply {
  try {
    return { kind: 'answer', id: request.id, ok: true, value: run(db, request) };
  } catch (error) {
    return { kind: 'answer', id: request.id, ok: false, failure: failureOf(error) };
  }
}

declare const self: {
  onmessage: ((event: MessageEvent<WireRequest>) => void) | null;
  postMessage(message: WireReply): void;
};

/** Opens the file and starts answering. Posts `ready` first; a damaged file posts `ready` with the failure and stays silent. */
export function serveWorkerDb(options: ServeOptions): void {
  let db: SqliteHandle;
  try {
    db = workerState().sqlite(options.def, options.name);
    // WAL + NORMAL: a commit is atomic and the file never corrupts; only a power cut may lose the newest commits, and a
    // lost commit loses its request row and its outbox row together, so a retry replays cleanly.
    db.run('PRAGMA synchronous = NORMAL');
    installSchema(db, options.schema ?? []);
  } catch (error) {
    self.postMessage({ kind: 'ready', failure: failureOf(error) });
    return;
  }
  self.onmessage = event => self.postMessage(answerRequest(db, event.data));
  self.postMessage({ kind: 'ready' });
}
