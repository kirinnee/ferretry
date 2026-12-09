/**
 * THE CRASH-LOOP BREAKER (§14 rule 7, diene's incident: an allocator crash-looped ~5,960 times in four days with no alert).
 * Pure: it reads the boots recorded in the last ten minutes. Five or more of them means the runner is dying on its way up, so it
 * holds off starting anything, for five minutes and doubling each further boot, and raises ONE ask for the streak.
 */
export const BREAKER_WINDOW_MS = 10 * 60_000;
const BREAKER_BOOTS = 5;
export const BREAKER_BASE_HOLD_MS = 5 * 60_000;
export const BREAKER_MAX_HOLD_MS = 30 * 60_000;

export type BreakerVerdict =
  | { readonly holding: false }
  | { readonly holding: true; readonly until: number; readonly raiseKey: string; readonly text: string };

/** `boots` are the instants of the boots in the window, oldest first, the one being made now included. */
export const breakerVerdict = (boots: readonly number[], now: number): BreakerVerdict => {
  const recent = boots.filter(at => at > now - BREAKER_WINDOW_MS && at <= now);
  const first = recent[0];
  if (first === undefined || recent.length < BREAKER_BOOTS) return { holding: false };
  const doublings = recent.length - BREAKER_BOOTS;
  const hold = Math.min(BREAKER_BASE_HOLD_MS * 2 ** doublings, BREAKER_MAX_HOLD_MS);
  return {
    holding: true,
    until: now + hold,
    // One ask for the whole streak: it is named by the first boot of the window the streak began in.
    raiseKey: `runner:crash-loop:${String(first)}`,
    text: `The loops runner restarted ${String(recent.length)} times in 10 minutes, so it starts nothing for ${String(Math.round(hold / 60_000))} minutes. Look at the daemon log.`,
  };
};
