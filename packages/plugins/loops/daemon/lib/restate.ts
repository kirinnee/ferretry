/** A database that cannot answer is a 503 the caller retries with the same request id; anything else is the defect it is. */
import { ApiError } from '@ferretry/kernel/contract';
import { LoopsStoreError } from './store.ts';

export const restate = (error: unknown): unknown =>
  error instanceof LoopsStoreError ? new ApiError(503, error.message, 'unavailable') : error;
