import { Database } from 'bun:sqlite';
import { err, ok } from '@ferretry/std';
import type { SqliteHandle } from '../contract/index.ts';
import type { ReceiptDb } from '../host/receipts/receipts-db.ts';
import { answerRequest } from '../worker-db/answer.ts';
import { installSchema } from '../worker-db/ops.ts';
import { type DbRequest, type DbResult, sharedClockMs } from '../worker-db/protocol.ts';

/**
 * The kernel's receipt store with no thread: the worker's own `answerRequest` over an in-memory sqlite file, so a test runs
 * the REAL operations (caps, replay check, settle) on the test clock. `fail` makes the next call answer that failure
 * (a worker that dropped), which is how a test crashes between the effect and its receipt.
 */
export interface MemoryReceiptDb extends ReceiptDb {
  readonly raw: SqliteHandle;
  /** The next `count` calls answer `failure` instead of running (default: one `timeout`). */
  failNext(count?: number, failure?: Extract<DbResult<never>, { ok: false }>['error']): void;
  /** Every call so far, in order (`op`), for a test that asserts what the kernel asked. */
  readonly calls: readonly string[];
}

export function memoryReceiptDb(nowMs: () => number): MemoryReceiptDb {
  const database = new Database(':memory:');
  const raw: SqliteHandle = {
    query: <Row>(sql: string, params: readonly unknown[] = []) =>
      database.query(sql).all(...(params as never[])) as Row[],
    run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
    transaction: fn => database.transaction(fn)(),
    close: () => database.close(),
  };
  installSchema(raw, []);
  const calls: string[] = [];
  let failures: Extract<DbResult<never>, { ok: false }>['error'][] = [];
  let id = 0;
  const call = async <T>(request: DbRequest): Promise<DbResult<T>> => {
    calls.push(request.op);
    const failure = failures.shift();
    if (failure !== undefined) return err(failure);
    const reply = answerRequest(
      raw,
      { ...request, id: ++id, at: nowMs(), startedAt: sharedClockMs(), deadlineMs: 60_000 },
      sharedClockMs(),
    );
    if (reply.kind !== 'answer') return err({ kind: 'failed', message: 'not an answer' });
    return reply.ok ? ok(reply.value as T) : err(reply.failure);
  };
  return {
    raw,
    calls,
    failNext: (count = 1, failure = { kind: 'timeout' }) => {
      failures = Array.from({ length: count }, () => failure);
    },
    mutate: mutation => call({ op: 'mutate', mutation }),
    settle: (caller, requestId, digest, result, options) =>
      call({
        op: 'settle',
        caller,
        requestId,
        ...(digest === undefined ? {} : { digest }),
        ...(options?.only === undefined ? {} : { only: options.only }),
        result,
      }),
    read: <Row>(sql: string, params: readonly unknown[] = []) =>
      call<readonly Row[]>({ op: 'read', sql, params, shape: 'point' }),
    sweep: async () => {
      let total = 0;
      for (;;) {
        const chunk = await call<{ deleted: number; more: boolean }>({ op: 'sweep' });
        if (!chunk.ok) return chunk;
        total += chunk.value.deleted;
        if (!chunk.value.more) return ok(total);
      }
    },
  };
}
