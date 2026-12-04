/**
 * HOW LONG A COLD OPEN MAY TAKE before the rig calls it failed, derived from the link, never picked by hand.
 *
 * The biggest single response a cold open waits for is the lead board (1,091 KiB as the daemon answers it). The shaper gives
 * EACH connection the profile's full rate, so that one response is what a connection must carry. Its time on a profile is
 *
 *   transfer = segments × (segmentBits / kbps + loss × stall)        segments = ceil(bytes / 1,460), stall = max(1 s, 2 × RTT)
 *   cap      = max(30 s, SETUP_RTTS × RTT + MARGIN × transfer + SLACK)
 *
 * (the expected time with the loss stalls included, a 1.5× margin for their variance, and 30 s of slack for the rest of the
 * page). On profile B that is 5 × 2 s + 1.5 × 446 s + 30 s ≈ 709 s; on A ≈ 142 s; on the clean control the 30 s floor.
 * A cap shorter than the transfer cuts a run off by construction, which says nothing about the app.
 */
import { type LinkProfile, SEGMENT_BYTES, stallMs } from '../../../../../scripts/test/shaper/index.ts';

/** The lead board as the daemon answers it: the largest response of a cold open. */
export const BOARD_RESPONSE_BYTES = 1091 * 1024;

/** Round trips before the first request byte can be answered: TCP, the WebSocket upgrade, the session hello, the request. */
const SETUP_RTTS = 5;
/** The expected transfer time is a mean; a run with more stalls than the mean still has to fit. */
const MARGIN = 1.5;
/** Time for everything else the page does before it paints (script, the shell, the render). */
const SLACK_MS = 30_000;
/** The least a cap ever is (the clean control). */
const FLOOR_MS = 30_000;

/** The expected time to carry `bytes` over one connection of `profile`: every segment's transmit time plus its share of stalls. */
export const expectedTransferMs = (profile: LinkProfile, bytes: number): number => {
  const segments = Math.ceil(bytes / SEGMENT_BYTES);
  const transmit = profile.kbps > 0 ? (SEGMENT_BYTES * 8) / profile.kbps : 0;
  return segments * (transmit + profile.loss * stallMs(profile));
};

/** The cap for a cold open over `profile`, in ms. */
export const loadCapMs = (profile: LinkProfile, bytes: number = BOARD_RESPONSE_BYTES): number =>
  Math.max(FLOOR_MS, Math.ceil(SETUP_RTTS * profile.rttMs + MARGIN * expectedTransferMs(profile, bytes) + SLACK_MS));
