/**
 * FULL-JITTER BACKOFF for the chat outbox's retry timer (D3c). On a slow, lossy link a fixed retry period makes every
 * stuck phone ask again at the same instant; the delay is instead a random point between nothing and an exponential
 * ceiling that doubles per failed round and stops growing at the cap.
 *
 * Pure: the random source is injected, so a test pins every draw.
 */

/** The ceiling doubles from this. */
const BACKOFF_BASE_MS = 1_000;
/** The ceiling never passes this. */
const BACKOFF_CAP_MS = 60_000;

export interface BackoffOptions {
  readonly baseMs?: number;
  readonly capMs?: number;
  /** A number in [0, 1). `Math.random` in a browser. */
  readonly random: () => number;
}

/** The longest the delay can be on this (0-based) failed round. */
export const backoffCeiling = (attempt: number, baseMs = BACKOFF_BASE_MS, capMs = BACKOFF_CAP_MS): number =>
  Math.min(capMs, baseMs * 2 ** Math.min(Math.max(0, attempt), 30));

/** How long to wait after the `attempt`-th failed round: uniform in [0, ceiling). */
export const fullJitterDelay = (attempt: number, options: BackoffOptions): number =>
  Math.floor(options.random() * backoffCeiling(attempt, options.baseMs, options.capMs));
