/**
 * The internet-down rule (design: machine › Case 17), as pure functions: how two probe answers make one verdict, when two
 * failed turns are a sign of an outage, the silence a ferret is owed back after one, and which ferrets get their one
 * pick-up.
 */
import type { Outage } from '../../contract/outages.ts';

/** How many outages the store keeps (the daily line reads the recent ones). */
export const OUTAGES_KEPT = 20;

/** Two ferrets with a network sign this close together are one connectivity test. */
export const NETWORK_SIGN_WINDOW_MS = 60_000;

/** A test this young is the answer; an older one is run again. */
export const TEST_FRESH_MS = 30_000;

/** How long one provider host has to answer before the probe reads as unclear. */
export const PROBE_TIMEOUT_MS = 5_000;

/** The most one test may take, whatever its probes do: after this the answer is `unknown`. */
export const VERDICT_BOUND_MS = 6_000;

/** The most ferrets one pick-up batch continues (one batch per 30 s tick). */
export const PICKUP_BATCH = 3;

/** How long after an outage ended a ferret may still be picked up (the ordinary ladder takes over after that). */
export const PICKUP_WINDOW_MS = 30 * 60_000;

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

/** Two DIFFERENT ferrets seen with a network sign inside {@link NETWORK_SIGN_WINDOW_MS}: the one trigger. Only the last minute is kept. */
export class NetworkWitness {
  private readonly seen = new Map<string, number>();

  /** Notes a ferret's sign at `nowMs`; answers whether a second ferret's sign makes it two within a minute. */
  see(ferret: string, nowMs: number): boolean {
    for (const [id, at] of this.seen) if (nowMs - at > NETWORK_SIGN_WINDOW_MS) this.seen.delete(id);
    this.seen.set(ferret, nowMs);
    return this.seen.size >= 2;
  }
}

/** The outage still open (no good test since it began), if any. */
export const openOutage = (outages: readonly Outage[]): Outage | undefined =>
  outages.findLast(o => o.until === undefined);

/** The outages with a new open one, or the SAME array when one is already open. */
export const beginOutage = (outages: readonly Outage[], nowMs: number): readonly Outage[] =>
  openOutage(outages) === undefined ? [...outages, { since: nowMs, pickedUp: [] }].slice(-OUTAGES_KEPT) : outages;

/** The outages with the open one ended, or the SAME array when none is open. */
export const endOutage = (outages: readonly Outage[], nowMs: number): readonly Outage[] =>
  openOutage(outages) === undefined
    ? outages
    : outages.map(o => (o.until === undefined ? { ...o, until: Math.max(nowMs, o.since) } : o));

/** The outages with `ferret` marked as picked up for the outage that began at `since`, or the SAME array when it already was. */
export const markPickedUp = (outages: readonly Outage[], since: number, ferret: string): readonly Outage[] =>
  outages.some(o => o.since === since && !o.pickedUp.includes(ferret))
    ? outages.map(o => (o.since === since ? { ...o, pickedUp: [...o.pickedUp, ferret] } : o))
    : outages;

/** When the last outage ended: a ferret's silence starts no earlier than this, so nothing is due the moment the network returns. */
export const silenceFloorOf = (outages: readonly Outage[]): number | undefined =>
  outages.reduce<number | undefined>(
    (floor, o) => (o.until === undefined ? floor : Math.max(floor ?? Number.NEGATIVE_INFINITY, o.until)),
    undefined,
  );

/** Mailbox's idempotency key for one ferret's pick-up of one outage: the same key twice is one message, across restarts. */
export const pickupSendId = (outage: Outage, ferret: string): string => `outage-${String(outage.since)}-${ferret}`;

/** What a pick-up needs to know of one ferret, all read just now. */
export interface PickupCandidate {
  readonly id: string;
  readonly autonomous: boolean;
  /** Stopped, or finished (it said `signal done`). */
  readonly ended: boolean;
  /** Whether its current launch started after the outage began. */
  readonly relaunched: boolean;
  /** When its model last wrote, or `undefined` when that could not be read. */
  readonly lastProgressMs: number | undefined;
}

/** Why a ferret is not picked up; `undefined` = it is owed one. Anything not proved is a refusal. */
export function pickupRefusal(outage: Outage, c: PickupCandidate): string | undefined {
  if (outage.pickedUp.includes(c.id)) return 'it already got its pick-up for this outage';
  if (!c.autonomous) return 'it is a ferret a person drives';
  if (c.ended) return 'it is stopped or finished';
  if (c.relaunched) return 'its current launch began after the outage did';
  if (c.lastProgressMs === undefined) return 'when it last made progress could not be read';
  if (c.lastProgressMs >= outage.since) return 'it made progress after the outage began';
  return undefined;
}

/** The ferrets owed a pick-up, in id order. */
export const pickupOrder = (outage: Outage, candidates: readonly PickupCandidate[]): readonly string[] =>
  candidates
    .filter(c => pickupRefusal(outage, c) === undefined)
    .map(c => c.id)
    .toSorted();

/** The milliseconds of `[fromMs, toMs)` the outages cover (an open outage counts to `nowMs`). */
export function downMsBetween(outages: readonly Outage[], fromMs: number, toMs: number, nowMs: number): number {
  return outages.reduce((sum, o) => {
    const start = Math.max(o.since, fromMs);
    const end = Math.min(o.until ?? nowMs, toMs);
    return sum + Math.max(0, end - start);
  }, 0);
}
