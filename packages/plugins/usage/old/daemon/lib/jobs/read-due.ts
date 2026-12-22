/** Successful reads tolerate one second of timer jitter; failure deadlines remain exact. */
export function usageReadDue(
  last: number | undefined,
  now: number,
  intervalMs: number,
  tolerateJitter: boolean,
): boolean {
  return last === undefined || last > now || now - last >= intervalMs - (tolerateJitter ? 1_000 : 0);
}
