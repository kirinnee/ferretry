/**
 * HOW THE APP SPREADS ITS RETRIES.
 *
 * One pure rule, so the clients that wait stay small and a test can name the numbers: {@link fullJitter}: a re-read waits
 * a random part of its backoff step, not the whole step, so a roomful of phones that lost the same link do not ask again
 * in the same second. How long a read may take is the link class's budget (`link-class.ts`).
 */

/** A jittered wait is never shorter than this, so a draw near zero cannot spin a retry loop. */
export const JITTER_FLOOR_MS = 250;

/** A uniform wait in `[JITTER_FLOOR_MS, ceiling]` (the whole step when it is shorter than the floor). */
export const fullJitter = (ceiling: number, random: () => number = Math.random): number =>
  ceiling <= JITTER_FLOOR_MS ? ceiling : Math.floor(JITTER_FLOOR_MS + random() * (ceiling - JITTER_FLOOR_MS));
