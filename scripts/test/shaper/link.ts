/**
 * THE PURE CORE OF THE LINK SHAPER: given when a chunk ARRIVED at the shaper, when does it LEAVE it?
 *
 * One direction of one link is a single-server queue, the way a slow phone link behaves for one TCP connection:
 *
 *   - bandwidth:  a chunk of `n` bytes occupies the link for `n * 8 / kbps` ms, and the next one waits for it;
 *   - loss:       a userspace proxy cannot drop TCP segments (TCP would hide the drop), so a drop is modelled as what it
 *                 COSTS TCP: with probability `loss` per segment, that segment and everything behind it (head-of-line
 *                 blocking) is held for a retransmit stall of `max(1000, 2 × rtt)` ms. This is a MODEL, not packet loss:
 *                 numbers are comparable before and after a change, not "what the phone sees";
 *   - latency:    once a segment has crossed the link it is delivered `rtt / 2` later, in order.
 *
 * No timers, no sockets, no clock: the caller passes `now` and a `random()`, so every rule is a unit test.
 */

/** One link's conditions. `kbps: 0` is an unlimited link; `rttMs: 0` is no delay. */
export interface LinkProfile {
  readonly name: string;
  readonly rttMs: number;
  readonly kbps: number;
  /** Probability in [0, 1) that a segment hits a retransmit stall. */
  readonly loss: number;
}

/** The segment size a chunk is split to, so a queue is honest about what is in front of a small write. */
export const SEGMENT_BYTES = 1460;

/** The smallest retransmit stall (the TCP minimum RTO), in ms. */
export const MIN_STALL_MS = 1000;

/** A retransmit stall: `max(1 s, 2 × rtt)`. */
export const stallMs = (profile: LinkProfile): number => Math.max(MIN_STALL_MS, 2 * profile.rttMs);

/** Splits `size` bytes into segment sizes (the last may be shorter). */
export const segmentsOf = (size: number): readonly number[] => {
  const sizes: number[] = [];
  for (let left = size; left > 0; left -= SEGMENT_BYTES) sizes.push(Math.min(left, SEGMENT_BYTES));
  return sizes;
};

/** The queue of one direction: when the link is next free (ms on the caller's clock). */
export interface LinkState {
  readonly freeAt: number;
}

export const IDLE_LINK: LinkState = { freeAt: 0 };

export interface Departure {
  /** Where this segment starts in the chunk, and how long it is. */
  readonly offset: number;
  readonly size: number;
  /** When it reaches the far end (ms on the caller's clock). */
  readonly releaseAt: number;
  /** Whether it hit a retransmit stall. */
  readonly stalled: boolean;
}

/** One chunk through one direction: its segments' departures, in order, and the queue after it. */
export const schedule = (
  state: LinkState,
  profile: LinkProfile,
  arrivalMs: number,
  size: number,
  random: () => number,
): { readonly state: LinkState; readonly departures: readonly Departure[] } => {
  let freeAt = state.freeAt;
  let offset = 0;
  const departures: Departure[] = [];
  for (const length of segmentsOf(size)) {
    const transmit = profile.kbps > 0 ? (length * 8) / profile.kbps : 0;
    const stalled = profile.loss > 0 && random() < profile.loss;
    freeAt = Math.max(freeAt, arrivalMs) + transmit + (stalled ? stallMs(profile) : 0);
    departures.push({ offset, size: length, releaseAt: freeAt + profile.rttMs / 2, stalled });
    offset += length;
  }
  return { state: { freeAt }, departures };
};

/** The control: no delay, no limit, no loss. */
export const CLEAN: LinkProfile = { name: 'clean', rttMs: 0, kbps: 0, loss: 0 };
/** A: a poor mobile link. */
export const PROFILE_A: LinkProfile = { name: 'A', rttMs: 800, kbps: 256, loss: 0.03 };
/** B: a very poor link. */
export const PROFILE_B: LinkProfile = { name: 'B', rttMs: 2000, kbps: 64, loss: 0.1 };
