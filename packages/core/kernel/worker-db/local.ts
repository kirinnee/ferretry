/**
 * THE WORKER DATABASE OF A PROCESS THAT HAS NO KERNEL AROUND IT: a Tail host (docs/process-bus.md). The daemon opens a
 * plugin's database on a worker thread through the state port; a hosted process has neither, so this opens one named file on
 * its own main thread, builds the same standard tables and the caller's schema, and answers `read`, `page` and `mutate`
 * through the worker's own `answerRequest`: the same replay check, guards and caps, never a second copy.
 *
 * The one difference from a worker is what it costs: a statement runs on the thread that asked, so a hosted process keeps its
 * statements few and short (the Tail log batches a whole group into one `mutate`). A call is answered once its statement ends,
 * so the deadline here only guards a caller that asked for one already past.
 */
import { Database } from 'bun:sqlite';
import { chmodSync } from 'node:fs';
import type { Clock } from '../contract/ports/clock.ts';
import type { SqliteHandle } from '../contract/ports/state.ts';
import { answerRequest } from './answer.ts';
import type { CallOptions, WorkerDb } from './client.ts';
import { installSchema } from './ops.ts';
import { DB_LIMITS, type DbFailure, type DbRequest, type DbResult, type WireReply } from './protocol.ts';

/** The calls a Tail host makes: the rest of a worker's surface (claim, changes, sweep) is the daemon's. */
export type LocalWorkerDb = Pick<WorkerDb, 'read' | 'page' | 'mutate'> & { close(): void };

export interface OpenLocalWorkerDbOptions {
  /** The database file; its folder is the caller's to have made (`0700`). */
  readonly file: string;
  /** The caller's tables and indexes, appended to the standard ones; append-only like a worker's. */
  readonly schema: readonly string[];
  readonly clock: Pick<Clock, 'nowMs'>;
  readonly deadlineMs?: number;
}

const failure = (message: string): DbFailure => ({ kind: 'failed', message });

export function openLocalWorkerDb(options: OpenLocalWorkerDbOptions): DbResult<LocalWorkerDb> {
  let raw: Database;
  let handle: SqliteHandle;
  try {
    raw = new Database(options.file, { create: true });
    raw.run('PRAGMA journal_mode = WAL');
    raw.run('PRAGMA synchronous = NORMAL');
    chmodSync(options.file, 0o600);
    handle = {
      query: <Row>(sql: string, params: readonly unknown[] = []) => raw.query(sql).all(...(params as never[])) as Row[],
      run: (sql, params = []) => ({ changes: raw.run(sql, params as never[]).changes }),
      transaction: fn => raw.transaction(fn)(),
      close: () => raw.close(),
    };
    installSchema(handle, options.schema, options.file);
  } catch (error) {
    return { ok: false, error: failure(error instanceof Error ? error.message : String(error)) };
  }
  const deadlineMs = options.deadlineMs ?? DB_LIMITS.deadlineMs;
  let ids = 0;
  const nextId = (): number => {
    ids += 1;
    return ids;
  };
  const ask = <T>(request: DbRequest, call?: CallOptions): DbResult<T> => {
    const now = options.clock.nowMs();
    const reply: WireReply = answerRequest(
      handle,
      { ...request, id: nextId(), at: now, startedAt: now, deadlineMs: call?.deadlineMs ?? deadlineMs },
      now,
    );
    if (reply.kind !== 'answer') return { ok: false, error: failure('the database gave no answer') };
    return reply.ok ? { ok: true, value: reply.value as T } : { ok: false, error: reply.failure };
  };
  return {
    ok: true,
    value: {
      read: async (sql, params = [], call) => ask({ op: 'read', sql, params, shape: 'point' }, call),
      page: async (sql, params = [], call) => ask({ op: 'read', sql, params, shape: 'page' }, call),
      mutate: async (mutation, call) => ask({ op: 'mutate', mutation }, call),
      close: () => raw.close(),
    },
  };
}
