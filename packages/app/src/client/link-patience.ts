/**
 * HOW PATIENT THE APP IS ON A SLOW LINK, AND HOW IT SPREADS ITS RETRIES.
 *
 * Two pure rules, so the clients that wait stay small and a test can name the numbers:
 *
 * - {@link patient}: on a slow link (the link mode is `saver`, read through Connections' contract port) a read gets three
 *   times as long to answer, never more than {@link PATIENCE_CEILING_MS}. The port carries the mode, not the RTT, so the
 *   factor is fixed; 3 x 20 s is already the ceiling.
 * - {@link fullJitter}: a re-read waits a random part of its backoff step, not the whole step, so a roomful of phones that
 *   lost the same link do not ask again in the same second.
 */
import { linkModePort } from '@ferretry/plugin-connections/contract';

const PATIENCE_FACTOR = 3;
export const PATIENCE_CEILING_MS = 60_000;
/** A jittered wait is never shorter than this, so a draw near zero cannot spin a retry loop. */
export const JITTER_FLOOR_MS = 250;

/** `base`, or three times it (at most 60 s) on a slow link. A base already over the ceiling is left alone. */
export const patient = (base: number, saver: boolean): number =>
  saver ? Math.max(base, Math.min(base * PATIENCE_FACTOR, PATIENCE_CEILING_MS)) : base;

/** A uniform wait in `[JITTER_FLOOR_MS, ceiling]` (the whole step when it is shorter than the floor). */
export const fullJitter = (ceiling: number, random: () => number = Math.random): number =>
  ceiling <= JITTER_FLOOR_MS ? ceiling : Math.floor(JITTER_FLOOR_MS + random() * (ceiling - JITTER_FLOOR_MS));

/** Whether this device is on a slow link now: the one cross-plugin read path (`linkModePort`). */
export const onSlowLink = (): boolean => linkModePort().linkMode() === 'saver';
