/**
 * THE BAD-LINK DETECTOR: a pure function from what this browser measured to "is the link slow enough to save data?".
 *
 * Inputs, all already on the page: the round trip of the carrier's own ping (no probe of ours — a probe would spend the
 * scarce link), the drops `carrier-drops` logged, and the browser's own hints where it has them (`navigator.connection`).
 *
 * ON  when the median round trip is {@link SLOW_RTT_MS} or more for {@link SLOW_FOR_MS}, or {@link DROPS_TO_TURN_ON}
 *     drops landed in {@link DROPS_WINDOW_MS}, or the browser says 2g or save-data.
 * OFF only after {@link FAST_FOR_MS} below {@link FAST_RTT_MS} with no drop, so a link that flickers does not flap the
 *     screen. Between the two thresholds nothing changes.
 *
 * A DROP IS COUNTED ONCE PER OUTAGE: one cut ends every session the page holds at once (several request lanes, more than
 * one machine), so drops that land within {@link OUTAGE_MS} of the first are the same outage. Which drops count at all is
 * the caller's (the store keeps only those that say THIS link failed).
 *
 * A measurement is only as good as it is new. A round trip older than {@link RTT_STALE_MS} is forgotten, and when the
 * newest one is that old the two sustained timers (slow for 30 s, fast for 2 min) start over: a gap in the measurement
 * is not time spent slow or fast. A drop or a browser hint needs no measurement and works either way.
 *
 * The thresholds are guesses tuned against the bad-network rig: its profile A (800 ms) and B (2,000 ms) are far above
 * ON, the clean control (a few ms) far below OFF. The clock is passed in, never read.
 */

/** Median round trip at or above this is a slow link. */
const SLOW_RTT_MS = 600;
/** The median must hold slow this long before the mode turns on. */
export const SLOW_FOR_MS = 30_000;
/** Median round trip below this counts toward turning the mode off. */
const FAST_RTT_MS = 300;
/** The link must stay fast, with no drop, this long before the mode turns off. */
export const FAST_FOR_MS = 120_000;
/** This many drops inside {@link DROPS_WINDOW_MS} turn the mode on. */
export const DROPS_TO_TURN_ON = 2;
export const DROPS_WINDOW_MS = 5 * 60_000;
/** Drops this close to the first of an outage are the same outage: one cut ends every session at once. */
export const OUTAGE_MS = 15_000;
/** Drops older than this are forgotten by the detector. */
const DROPS_KEPT_MS = 10 * 60_000;
/**
 * How many of the newest round trips the median is taken over (the ping runs every 5 s, so five is about 25 s of
 * history). TUNABLE: like every threshold above, it is a guess to be tuned from the bad-network rig's data.
 */
const RTT_SAMPLES_KEPT = 5;
/**
 * A round trip older than this no longer says how the link is now. The ping runs every 5 s, so four pings in a row can
 * be missed or skipped (an unmatchable overlap, a frozen page) before the measurement lapses. It must stay under
 * {@link SLOW_FOR_MS}, or a lone old sample could stand for the whole slow stretch. TUNABLE.
 */
export const RTT_STALE_MS = 20_000;

/** One measured round trip and when it arrived. */
interface RttSample {
  readonly at: number;
  readonly ms: number;
}

/** The slice of `navigator.connection` the detector reads; every part may be missing (iOS has none). */
export interface LinkHints {
  readonly effectiveType?: string;
  readonly rtt?: number;
  readonly saveData?: boolean;
}

/** Why the mode turned on: what was measured, so the banner can say it. */
export type LinkReason =
  | { readonly kind: 'slow'; readonly medianMs: number }
  | { readonly kind: 'drops'; readonly outages: number }
  | { readonly kind: 'browser' };

/** What the detector remembers between readings. A plain value: the store owns where it lives. */
export interface LinkState {
  /** Newest last, at most {@link RTT_SAMPLES_KEPT}, none older than {@link RTT_STALE_MS} at the last reading. */
  readonly rtts: readonly RttSample[];
  /** Since when the median has been {@link SLOW_RTT_MS} or more, without a gap. */
  readonly slowSince: number | undefined;
  /** Since when the median has been below {@link FAST_RTT_MS} with no drop, without a gap. */
  readonly fastSince: number | undefined;
  /** The decision so far (the hysteresis memory). */
  readonly saver: boolean;
  /** Why it is on, kept from the reading that turned it on; `undefined` while it is off. */
  readonly reason: LinkReason | undefined;
}

export const INITIAL_LINK_STATE: LinkState = Object.freeze({
  rtts: [],
  slowSince: undefined,
  fastSince: undefined,
  saver: false,
  reason: undefined,
});

/** Everything one reading sees. `dropsAt` are the epoch ms of drops that count (the caller leaves out hidden-page ones). */
export interface LinkReading {
  readonly now: number;
  /** A new round trip to add, if this reading is one. */
  readonly rttMs?: number;
  readonly dropsAt: readonly number[];
  readonly hints: LinkHints;
}

/** The middle of the values; the mean of the two middle ones for an even count. `undefined` for none. */
export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** The start of each outage: the drops, oldest first, with every drop within {@link OUTAGE_MS} of its outage's first folded in. */
export function outagesOf(dropsAt: readonly number[]): readonly number[] {
  const starts: number[] = [];
  for (const at of [...dropsAt].sort((left, right) => left - right)) {
    const last = starts.at(-1);
    if (last === undefined || at - last > OUTAGE_MS) starts.push(at);
  }
  return starts;
}

/** Whether the browser itself says the link is poor: 2g, a data saver, or a coarse round trip already slow. */
export function hintsSayBad(hints: LinkHints): boolean {
  if (hints.saveData === true) return true;
  if (hints.effectiveType === '2g' || hints.effectiveType === 'slow-2g') return true;
  return typeof hints.rtt === 'number' && Number.isFinite(hints.rtt) && hints.rtt >= SLOW_RTT_MS;
}

/** One reading in, the next state out. Pure: the same state and reading always give the same answer. */
export function readLink(state: LinkState, reading: LinkReading): LinkState {
  const { now } = reading;
  const fresh = state.rtts.filter(sample => sample.at <= now && now - sample.at <= RTT_STALE_MS);
  // Nothing fresh left: the measurement lapsed, and the time since then was neither slow nor fast.
  const measured = fresh.length > 0;
  const rtts =
    reading.rttMs !== undefined && Number.isFinite(reading.rttMs) && reading.rttMs >= 0
      ? [...fresh, { at: now, ms: reading.rttMs }].slice(-RTT_SAMPLES_KEPT)
      : fresh;
  const middle = median(rtts.map(sample => sample.ms));
  const priorSlowSince = measured ? state.slowSince : undefined;
  const priorFastSince = measured ? state.fastSince : undefined;
  const recent = outagesOf(reading.dropsAt.filter(at => now - at <= DROPS_KEPT_MS && at <= now));
  const inWindow = recent.filter(at => now - at <= DROPS_WINDOW_MS).length;
  const lastDrop = recent.length === 0 ? undefined : Math.max(...recent);

  const slowSince = middle !== undefined && middle >= SLOW_RTT_MS ? (priorSlowSince ?? now) : undefined;
  // A drop restarts the quiet clock: fast means fast AND no drop since it began.
  const quiet =
    middle !== undefined && middle < FAST_RTT_MS && (lastDrop === undefined || lastDrop < (priorFastSince ?? now));
  const fastSince = quiet ? (priorFastSince ?? now) : undefined;

  const slow = slowSince !== undefined && now - slowSince >= SLOW_FOR_MS;
  const dropping = inWindow >= DROPS_TO_TURN_ON;
  const browser = hintsSayBad(reading.hints);
  const turnOff = fastSince !== undefined && now - fastSince >= FAST_FOR_MS;
  const saver = slow || dropping || browser ? true : state.saver && !turnOff;
  const reason: LinkReason | undefined = !saver
    ? undefined
    : state.saver && state.reason !== undefined
      ? state.reason
      : slow && middle !== undefined
        ? { kind: 'slow', medianMs: middle }
        : dropping
          ? { kind: 'drops', outages: inWindow }
          : { kind: 'browser' };
  return { rtts, slowSince, fastSince, saver, reason };
}
