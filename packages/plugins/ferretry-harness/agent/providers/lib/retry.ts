// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/providers.py (_retry_after, StreamFailure.retry_after) — MIT, Copyright (c) Microsoft Corporation. Changes: backoff schedule is new; Retry-After-ms and HTTP-date parsing kept.

export const RETRY_AFTER_CAP_MS = 120_000;
export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_CAP_MS = 30_000;

export interface HeaderReader {
  get(name: string): string | null;
}

/** Whether an HTTP status is worth sending again: timeout, conflict, rate limit and every server failure (529 included). */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

/** Milliseconds the server asked us to wait (`retry-after-ms`, `retry-after` seconds or an HTTP date), or undefined. */
export function retryAfterMs(headers: HeaderReader | undefined, nowMs: number): number | undefined {
  if (headers === undefined) return undefined;
  const ms = headers.get('retry-after-ms');
  if (ms !== null && ms.trim() !== '') {
    const n = Number(ms);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const raw = headers.get('retry-after');
  if (raw === null || raw.trim() === '') return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - nowMs);
}

/** Wait before attempt `attempt` (0 = the first retry): exponential with up to 25% jitter, capped; `random` is in [0, 1). */
export function backoffMs(attempt: number, random: number): number {
  const exp = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.round(exp * (1 - 0.25 * random));
}

/**
 * How long to wait before the next try, or undefined when the server asked for longer than we are willing to wait (the
 * caller then fails with the rate-limit sentence instead of hanging a turn for minutes).
 */
export function waitBeforeRetry(attempt: number, random: number, asked: number | undefined): number | undefined {
  if (asked === undefined) return backoffMs(attempt, random);
  if (asked > RETRY_AFTER_CAP_MS) return undefined;
  return Math.max(asked, 0);
}
