/**
 * The main thread's end: one database worker per plugin store. The main thread only posts a message and decodes the
 * answer; it never opens the file, never runs a statement and never waits without a bound.
 *
 *   - Every call has a deadline (2 s): a miss answers `timeout`. A deadline does NOT free the worker (bun:sqlite is
 *     synchronous), so the call keeps its place in the queue until the worker really answers.
 *   - At most 64 calls are in flight per database; the 65th answers `busy` at once.
 *   - A sweep is chunked (500 rows per transaction) and yields to the event loop between chunks.
 */
import { type Result, err, milliseconds, ok } from '@ferretry/std';
import type { Clock, StateFileDef, WorkerHandle, WorkersPort } from '../contract/index.ts';
import { StoreDamagedError } from '../host/state/errors.ts';
import {
  type ChangesAnswer,
  DB_LIMITS,
  type DbFailure,
  type DbRequest,
  type DbResult,
  type LeasedEffect,
  type Mutation,
  type MutationAnswer,
  type SweepAnswer,
  type WireReply,
} from './protocol.ts';

/** How long the main thread spent on one message: the encode and post, or the decode of an answer. */
export interface MainSlice {
  readonly phase: 'post' | 'reply';
  readonly ms: number;
}

export interface OpenWorkerDbOptions {
  readonly workers: WorkersPort;
  /** The plugin's worker module (one `serveWorkerDb` call). */
  readonly url: URL;
  readonly def: StateFileDef;
  /** The grant's member name, for a collection file. */
  readonly name?: string;
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'sleep'>;
  readonly deadlineMs?: number;
  readonly queueMax?: number;
  /** Told how long each post and each reply took on this thread (the never-block measure). */
  readonly observe?: (slice: MainSlice) => void;
}

export interface CallOptions {
  readonly deadlineMs?: number;
}

export interface WorkerDb {
  /** A point read: ≤ 1 MiB of JSON back. */
  read<Row>(sql: string, params?: readonly unknown[], options?: CallOptions): Promise<DbResult<readonly Row[]>>;
  /** A list read: the statement must carry a LIMIT; ≤ 256 KiB of JSON back. */
  page<Row>(sql: string, params?: readonly unknown[], options?: CallOptions): Promise<DbResult<readonly Row[]>>;
  /** One transaction: replay check, statements, stored result, change marks, outbox effects. */
  mutate(mutation: Mutation, options?: CallOptions): Promise<DbResult<MutationAnswer>>;
  /** Leases effects that are due; the same effect is not handed out again until the lease ends. */
  claim(limit: number, leaseMs: number, options?: CallOptions): Promise<DbResult<readonly LeasedEffect[]>>;
  complete(effectId: string, options?: CallOptions): Promise<DbResult<null>>;
  changesSince(since: number, limit: number, options?: CallOptions): Promise<DbResult<ChangesAnswer>>;
  /** The whole 7-day sweep, chunk by chunk; the rows removed. */
  sweep(): Promise<DbResult<number>>;
  /** Calls posted and not yet answered (an expired call still counts: the worker is still on it). */
  inflight(): number;
  close(): Promise<void>;
}

interface Waiting {
  settled: boolean;
  readonly settle: (result: DbResult<unknown>) => void;
  readonly cancel: () => void;
}

const failed = (message: string): DbFailure => ({ kind: 'failed', message });

/** Opens the store's worker. A damaged file throws the kernel's `StoreDamagedError`; nothing is wiped or migrated. */
export async function openWorkerDb(options: OpenWorkerDbOptions): Promise<WorkerDb> {
  const { clock, observe } = options;
  const deadlineMs = options.deadlineMs ?? DB_LIMITS.deadlineMs;
  const queueMax = options.queueMax ?? DB_LIMITS.queueMax;
  const worker: WorkerHandle = options.workers.start(options.url, {
    state: [options.name === undefined ? options.def : { def: options.def, name: options.name }],
  });
  const waiting = new Map<number, Waiting>();
  let sequence = 0;
  let closed = false;
  let onReady: ((reply: Extract<WireReply, { kind: 'ready' }>) => void) | undefined;

  const failAll = (failure: DbFailure): void => {
    closed = true;
    for (const [id, wait] of [...waiting]) {
      waiting.delete(id);
      wait.cancel();
      if (!wait.settled) wait.settle(err(failure));
    }
  };

  worker.onMessage(message => {
    const started = performance.now();
    const reply = message as WireReply;
    if (reply.kind === 'ready') onReady?.(reply);
    else {
      const wait = waiting.get(reply.id);
      if (wait !== undefined) {
        waiting.delete(reply.id);
        wait.cancel();
        if (!wait.settled) wait.settle(reply.ok ? ok(reply.value) : err(reply.failure));
      }
    }
    observe?.({ phase: 'reply', ms: performance.now() - started });
  });
  worker.onExit(exit => failAll(failed(`the database worker ended (code ${exit.code})`)));

  const ready = await new Promise<Extract<WireReply, { kind: 'ready' }> | undefined>(resolve => {
    const cancel = clock.after(milliseconds(DB_LIMITS.openDeadlineMs), () => resolve(undefined));
    onReady = reply => {
      cancel();
      resolve(reply);
    };
    worker.onExit(() => resolve(undefined));
  });
  if (ready === undefined || ready.failure !== undefined) {
    closed = true;
    await worker.terminate();
    if (ready?.failure?.kind === 'damaged') throw new StoreDamagedError(ready.failure.damage);
    throw new Error(
      ready?.failure?.kind === 'failed' ? ready.failure.message : 'the database worker did not open its file in time',
    );
  }

  function call<T>(request: DbRequest, call: CallOptions = {}): Promise<DbResult<T>> {
    if (closed) return Promise.resolve(err(failed('the database is closed')));
    if (waiting.size >= queueMax) return Promise.resolve(err({ kind: 'busy' }));
    const started = performance.now();
    const id = ++sequence;
    return new Promise(resolve => {
      const wait: Waiting = {
        settled: false,
        settle: result => {
          wait.settled = true;
          resolve(result as DbResult<T>);
        },
        cancel: clock.after(milliseconds(call.deadlineMs ?? deadlineMs), () => {
          if (!wait.settled) wait.settle(err({ kind: 'timeout' }));
        }),
      };
      waiting.set(id, wait);
      worker.post({ ...request, id, at: clock.nowMs() });
      observe?.({ phase: 'post', ms: performance.now() - started });
    });
  }

  async function sweep(): Promise<DbResult<number>> {
    let total = 0;
    for (;;) {
      const chunk: Result<SweepAnswer, DbFailure> = await call<SweepAnswer>(
        { op: 'sweep' },
        { deadlineMs: 5 * deadlineMs },
      );
      if (!chunk.ok) return chunk;
      total += chunk.value.deleted;
      if (!chunk.value.more) return ok(total);
      await clock.sleep(milliseconds(1));
    }
  }

  return {
    read: (sql, params = [], o) => call({ op: 'read', sql, params, shape: 'point' }, o),
    page: (sql, params = [], o) => call({ op: 'read', sql, params, shape: 'page' }, o),
    mutate: (mutation, o) => call({ op: 'mutate', mutation }, o),
    claim: (limit, leaseMs, o) => call({ op: 'claim', limit, leaseMs }, o),
    complete: (effectId, o) => call({ op: 'complete', effectId }, o),
    changesSince: (since, limit, o) => call({ op: 'changes', since, limit }, o),
    sweep,
    inflight: () => waiting.size,
    close: async () => {
      failAll(failed('the database is closed'));
      await worker.terminate();
    },
  };
}
