import type { SessionResumeSettings } from './settings.ts';

/** The backoff for one attempt: doubling from the base, clamped to the configured ceiling. */
export function retryDelayMs(attempt: number, settings: SessionResumeSettings): number {
  if (attempt <= 0) return settings.retryBackoffBaseMs;
  // Computed on the exponent rather than by doubling a number, so a large attempt cannot overflow
  // to Infinity before the clamp sees it.
  const doublings = Math.min(attempt - 1, 32);
  return Math.min(settings.retryBackoffMaxMs, settings.retryBackoffBaseMs * 2 ** doublings);
}
