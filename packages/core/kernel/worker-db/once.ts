/**
 * What a `via: 'store'` handler answers when its store's `mutate` fails (CORE-6d; the rules are `contract/once.ts`). Kept beside the
 * worker-db failure type it reads, so the contract itself imports nothing from the kernel.
 */
import { ONCE_CODES, outcomeUnknown, requestIdReused } from '../contract/once.ts';
import { type ApiResponse, errorResponse } from '../contract/http.ts';
import { KERNEL_REFUSALS } from '../contract/refusals.ts';
import { type DbFailure, isCounterDamaged } from './protocol.ts';

/** The sentence for a caller over its cap, naming what it holds. */
export const callerFull = (failure: Extract<DbFailure, { kind: 'caller-full' }>): ApiResponse => ({
  ...errorResponse(
    429,
    `this caller already holds ${failure.rows} request ids (${failure.bytes} bytes); a new id is refused until older ones age out of their window. Other callers are not affected.`,
    ONCE_CODES.callerFull,
  ),
  noEffect: true,
});

/**
 * A worker-db failure on a `via: 'store'` mutation, as one answer. `timeout` and a restarted worker leave the outcome
 * unknown, so the answer names the route's reconcile read; everything else certainly did nothing.
 */
export function dbFailureResponse(failure: DbFailure, reconcile: string): ApiResponse {
  const nothing = (status: number, message: string, code: string): ApiResponse => ({
    ...errorResponse(status, message, code),
    noEffect: true,
  });
  switch (failure.kind) {
    case 'conflict':
      return { ...requestIdReused(), noEffect: true };
    case 'caller-full':
      return callerFull(failure);
    case 'timeout':
      return outcomeUnknown(reconcile);
    case 'too-large':
      return nothing(
        413,
        `this answer is too large to keep exactly once (${failure.bytes} of ${failure.cap} bytes)`,
        'too_large',
      );
    case 'busy':
      return nothing(503, 'this store is busy; try again shortly', 'store_busy');
    case 'damaged':
      return nothing(503, failure.damage.sentence, ONCE_CODES.unavailable);
    case 'stale':
      return nothing(409, 'this changed while it was being applied; nothing changed, read it again', 'stale');
    case 'failed':
      if (isCounterDamaged(failure)) return nothing(503, failure.message, ONCE_CODES.unavailable);
      return nothing(503, 'this store could not apply the change; nothing changed', ONCE_CODES.unavailable);
    case 'lease-lost':
      return nothing(503, 'this store could not apply the change; nothing changed', ONCE_CODES.unavailable);
    case 'upgrading':
      return nothing(
        503,
        `this store's saved data is being upgraded${failure.percent === undefined ? '' : ` (${failure.percent}%)`}; nothing ran, try again shortly`,
        KERNEL_REFUSALS.storeUpgrading.code,
      );
  }
}
