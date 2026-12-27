/**
 * HOW LONG A SLOW LINK IS GIVEN: the three numbers the carrier socket reads from a measured round trip. Pure — a clock,
 * a timer or a random number is never read here — so every bound below is a plain assertion in a suite.
 *
 * A ping every 5 s and a 5 s silence meant "dead" is right for a good link and wrong for a slow one: at a 2 s round
 * trip one lost segment costs a retransmit of several round trips, and a live socket was closed. The deadlines grow with
 * the link and never past a cap, so a dead socket is still found: worst case `KEEPALIVE_INTERVAL_MS` + the cap.
 */

/** The keepalive deadline of a link nobody has measured: today's value (`RELAY_KEEPALIVE_DEADLINE_MS`). */
const KEEPALIVE_DEADLINE_FLOOR_MS = 5_000;
/** The longest a ping may go unanswered, however slow the link measures: a dead socket is found within it. */
export const KEEPALIVE_DEADLINE_CAP_MS = 20_000;
/** The direct leg's acceptance deadline for a machine nobody has measured (and the least it ever gets). */
const DIRECT_ACCEPT_FLOOR_MS = 4_000;
/** The longest a direct leg may take to be accepted; also the one retry's deadline for a machine with no history. */
export const DIRECT_ACCEPT_CAP_MS = 15_000;

/** Why a session closed its carrier: a whole deadline that fits the line passed and it heard nothing. The WebRTC carrier reads these words. */
export const NO_HEARTBEAT = 'no heartbeat';
export const NO_SESSION = 'no session';

/** How many answered pings the median is taken over: enough that one stalled pong does not move it. */
export const RTT_WINDOW = 5;

const clamp = (value: number, floor: number, cap: number): number => Math.min(cap, Math.max(floor, value));

/** The middle sample, or `undefined` for none. Even counts take the upper middle: the safer (slower) reading. */
export function median(samples: readonly number[]): number | undefined {
  if (samples.length === 0) return undefined;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** max(5 s, 4 x median RTT + 2 s), capped at 20 s. With no sample it is the floor: nothing is known, so nothing is given. */
export function keepaliveDeadlineMs(rtts: readonly number[]): number {
  const middle = median(rtts);
  return middle === undefined
    ? KEEPALIVE_DEADLINE_FLOOR_MS
    : clamp(4 * middle + 2_000, KEEPALIVE_DEADLINE_FLOOR_MS, KEEPALIVE_DEADLINE_CAP_MS);
}

/** How long nothing at all may be heard after a question before a connection counts as silent: as a ping's deadline, over the slowest of these round trips, with the least wait the caller names. */
export function silentAfterMs(rtts: readonly number[], floorMs: number): number {
  return rtts.length === 0 ? floorMs : clamp(4 * Math.max(...rtts) + 2_000, floorMs, KEEPALIVE_DEADLINE_CAP_MS);
}

/** max(4 s, 5 x the machine's last known RTT), capped at 15 s. A machine with no history gets the floor. */
export function directAcceptDeadlineMs(lastRtt: number | undefined): number {
  return lastRtt === undefined
    ? DIRECT_ACCEPT_FLOOR_MS
    : clamp(5 * lastRtt, DIRECT_ACCEPT_FLOOR_MS, DIRECT_ACCEPT_CAP_MS);
}

/** How many times one leg is dialled again after the daemon's link said it was full (`4429`) before it counts as failed. */
export const BUSY_RETRIES_MAX = 4;
const BUSY_RETRY_BASE_MS = 500;
const BUSY_RETRY_CAP_MS = 4_000;

/**
 * The wait before retry number `attempt` (0 first) of a full link: 0.5, 1, 2, 4 s, with EQUAL jitter — half fixed, half
 * `random` (a number in [0, 1)) — so two tabs refused together do not come back together, and none comes back at once.
 */
export function busyRetryDelayMs(attempt: number, random: number): number {
  const ceiling = Math.min(BUSY_RETRY_CAP_MS, BUSY_RETRY_BASE_MS * 2 ** attempt);
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}
