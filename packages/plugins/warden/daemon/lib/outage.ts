/**
 * The internet-down rule (design: machine › Case 17), as pure functions: how two probe answers make one verdict, how the
 * outage ledger (history) changes, and when a ferret's silence is owed a fresh start.
 */
import type { Outage } from '../../contract/outages.ts';

/** How many outages the store keeps (the daily line reads the recent ones). */
export const OUTAGES_KEPT = 20;

/** A test this young is the answer; an older one is run again. */
export const TEST_FRESH_MS = 30_000;

/** How long one provider host has to answer before the probe reads as unclear. */
export const PROBE_TIMEOUT_MS = 5_000;

/** The most one test may take, whatever its probes do: after this the answer is `unknown`. */
export const VERDICT_BOUND_MS = 6_000;

/** What one probe of one host found: it replied with anything, it failed at the connection (refused, no such name), or it proved nothing. */
export type Reach = 'answered' | 'failed' | 'unclear';

export type Online = 'online' | 'offline' | 'unknown';

/** Any reply from any host is online; every host failing at the connection is offline; anything else proves nothing. */
export const verdictOf = (answers: readonly Reach[]): Online =>
  answers.includes('answered')
    ? 'online'
    : answers.length > 0 && answers.every(a => a === 'failed')
      ? 'offline'
      : 'unknown';

/** The outage still open (no good test since it began), if any. */
export const openOutage = (outages: readonly Outage[]): Outage | undefined =>
  outages.findLast(o => o.until === undefined);

/** The outages with a new open one, or the SAME array when one is already open. */
export const beginOutage = (outages: readonly Outage[], nowMs: number): readonly Outage[] =>
  openOutage(outages) === undefined ? [...outages, { since: nowMs }].slice(-OUTAGES_KEPT) : outages;

/** The outages with the open one ended, or the SAME array when none is open. */
export const endOutage = (outages: readonly Outage[], nowMs: number): readonly Outage[] =>
  openOutage(outages) === undefined
    ? outages
    : outages.map(o => (o.until === undefined ? { ...o, until: Math.max(nowMs, o.since) } : o));

/** When the last outage ended: a ferret's silence starts no earlier than this, so nothing is due the moment the network returns. */
export const silenceFloorOf = (outages: readonly Outage[]): number | undefined =>
  outages.reduce<number | undefined>(
    (floor, o) => (o.until === undefined ? floor : Math.max(floor ?? Number.NEGATIVE_INFINITY, o.until)),
    undefined,
  );

/** The milliseconds of `[fromMs, toMs)` the outages cover (an open outage counts to `nowMs`). */
export function downMsBetween(outages: readonly Outage[], fromMs: number, toMs: number, nowMs: number): number {
  return outages.reduce((sum, o) => {
    const start = Math.max(o.since, fromMs);
    const end = Math.min(o.until ?? nowMs, toMs);
    return sum + Math.max(0, end - start);
  }, 0);
}
