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

/** How long a first silent test has to be old before a second one confirms it (two probe deadlines and a margin). */
export const SILENT_CONFIRM_MS = 20_000;

/** A silent test this old is no first of a run any more: the next silent test is a new first, so two far apart are never an outage. */
export const SILENT_LAPSE_MS = 300_000;

/**
 * What one probe of one host found: it replied with anything, it failed at the connection (refused, no such name), it got NO
 * ANSWER in time (`silent`: what a network that swallows packets does, and also what one slow provider does), or it proved
 * nothing (a reset, a host the manifest refuses, any other error).
 */
export type Reach = 'answered' | 'failed' | 'silent' | 'unclear';

export type Online = 'online' | 'offline' | 'unknown';

/** Any reply from any host is online; every host failing at the connection is offline; anything else proves nothing. */
export const verdictOf = (answers: readonly Reach[]): Online =>
  answers.includes('answered')
    ? 'online'
    : answers.length > 0 && answers.every(a => a === 'failed')
      ? 'offline'
      : 'unknown';

/**
 * Whether one test looks like a network that swallows packets: more than one host was asked, none answered, each of them failed
 * or got no answer in time, and at least one got no answer. One such test proves nothing (a slow provider does the same); a
 * second one a while later is the outage. A host that proved nothing (`unclear`) breaks it. Pure.
 */
export const silenceOf = (answers: readonly Reach[]): boolean =>
  answers.length > 1 && answers.every(a => a === 'failed' || a === 'silent') && answers.includes('silent');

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
