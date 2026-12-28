/** What every route of this plugin reads of a call, and how a store that cannot answer is said. */
import { ApiError, type CallContext, headerValue } from '@ferretry/kernel/contract';
import { LoopsStoreError } from './lib/store.ts';

const REQUEST_ID_HEADER = 'x-fy-request-id';

export const requestId = (call: Pick<CallContext, 'request'>): string =>
  headerValue(call.request, REQUEST_ID_HEADER) ?? crypto.randomUUID();

/** A database that cannot answer is a 503 the caller retries with the same request id; anything else is the defect it is. */
export const restate = (error: unknown): unknown =>
  error instanceof LoopsStoreError ? new ApiError(503, error.message, 'unavailable') : error;
