/**
 * THE RELAY'S ROUND TRIP, MEASURED THROUGH THE DAEMON (`docs/relay-protocol.md` §8, "What a relay ping measures").
 *
 * A relay's `fy-pong` is answered by the edge at the Durable Object, so it never crosses the object's leg to the
 * daemon: it reads LOW against a tunnel or direct ping, which the daemon answers itself. To make the carriers
 * comparable, the relay's reported round trip is the time one sealed read of the machine takes — phone to daemon and
 * back, through the relay — instead of the pong's. The pong still keeps the socket alive; it just no longer names the
 * figure.
 *
 * A sealed read is a binary frame, which wakes the object (§8, "What `fy-pong` cannot prove"), so it is spaced: at
 * most one in flight per machine and one per {@link RELAY_PROBE_INTERVAL_MS}, however many sessions ping. That stays
 * inside the 20 s a measurement counts as fresh (`RTT_STALE_MS`).
 */

/** The shortest gap between two reads of one machine. */
export const RELAY_PROBE_INTERVAL_MS = 10_000;

export interface RelayRoundTripDependencies {
  /** One real read of the machine through the held client: resolves `true` when the machine answered. */
  readonly probe: (daemonId: string) => Promise<boolean>;
  /** A clock that only moves forward. */
  readonly monotonic: () => number;
}

export class RelayRoundTrip {
  readonly #startedAt = new Map<string, number>();
  readonly #inFlight = new Set<string>();

  constructor(private readonly deps: RelayRoundTripDependencies) {}

  /**
   * Reads the machine once and returns how long that took, in ms. `undefined` when it is too soon after the last read,
   * one is already out, or the read got no answer — a missing answer is no round trip, never a long one.
   */
  async measure(daemonId: string): Promise<number | undefined> {
    const begun = this.deps.monotonic();
    const last = this.#startedAt.get(daemonId);
    if (this.#inFlight.has(daemonId) || (last !== undefined && begun - last < RELAY_PROBE_INTERVAL_MS)) {
      return undefined;
    }
    this.#startedAt.set(daemonId, begun);
    this.#inFlight.add(daemonId);
    try {
      if (!(await this.deps.probe(daemonId))) return undefined;
      return Math.max(0, this.deps.monotonic() - begun);
    } catch {
      return undefined;
    } finally {
      this.#inFlight.delete(daemonId);
    }
  }
}
