/**
 * One request to one answer, as a plain function over a `SqliteHandle` (the worker calls it; a unit test calls it with
 * no thread). It never throws. Two rules live here because they apply to EVERY operation:
 *   - a request dequeued after its deadline was already answered `timeout` on the main side, so it is not run;
 *   - no answer carries more than `answerCapBytes` back to the main thread (a read has its own, lower cap).
 */
import type { SqliteHandle, StateDamage } from '../contract/index.ts';
import { StoreDamagedError } from '../host/state/errors.ts';
import {
  changesSince,
  claimOutbox,
  completeOutbox,
  mutate,
  readRows,
  releaseOutbox,
  settleRequest,
  sweepChunk,
} from './ops.ts';
import { DB_LIMITS, type DbFailure, OpFailure, type WireReply, type WireRequest } from './protocol.ts';

export function failureOf(error: unknown): DbFailure {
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
      return claimOutbox(db, request.at, request.limit, request.leaseMs, request.maxAttempts);
    case 'complete':
      completeOutbox(db, request.effectId, request.leaseToken);
      return null;
    case 'release':
      return releaseOutbox(db, request.effectId, request.leaseToken, request.retryAt, request.maxAttempts);
    case 'changes':
      return changesSince(db, request.since, request.limit);
    case 'settle':
      return settleRequest(
        db,
        request.at,
        request.caller,
        request.requestId,
        request.digest,
        request.result,
        request.only,
      );
    case 'sweep':
      return sweepChunk(db, request.at);
  }
}

const refuse = (id: number, failure: DbFailure): WireReply => ({ kind: 'answer', id, ok: false, failure });

/** `now` is the worker's wall clock; `request.startedAt` is the caller's, taken when the call began. */
export function answerRequest(db: SqliteHandle, request: WireRequest, now: number): WireReply {
  if (now > request.startedAt + request.deadlineMs) return refuse(request.id, { kind: 'timeout' });
  try {
    const value = run(db, request);
    // A read was measured against its own cap already; everything else is measured here.
    if (request.op !== 'read') {
      const bytes = Buffer.byteLength(JSON.stringify(value) ?? 'null', 'utf8');
      if (bytes > DB_LIMITS.answerCapBytes)
        return refuse(request.id, { kind: 'too-large', bytes, cap: DB_LIMITS.answerCapBytes });
    }
    return { kind: 'answer', id: request.id, ok: true, value };
  } catch (error) {
    return refuse(request.id, failureOf(error));
  }
}
