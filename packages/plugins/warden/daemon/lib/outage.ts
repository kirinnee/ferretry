/**
 * The internet-down rule (design: machine › Case 17), as pure functions: what a network sign looks like, when two of them
 * are an outage, which host a ferret's harness talks to, and which ferrets get their one pick-up and in what order.
 */
import type { Outage } from '../../contract/outages.ts';

/** How many outages the store keeps (the daily line reads the recent ones). */
export const OUTAGES_KEPT = 20;

/** Two ferrets with a network sign this close together are one connectivity test. */
export const NETWORK_SIGN_WINDOW_MS = 60_000;

/** A test this young is the answer; an older one is run again. */
export const TEST_FRESH_MS = 30_000;

/** How long one provider host has to answer before it counts as failed at the connection. */
export const PROBE_TIMEOUT_MS = 5_000;

/** The most ferrets one pick-up batch continues (one batch per 30 s tick). */
export const PICKUP_BATCH = 3;

/** A ferret's last model output this long after the outage began is progress: it was not cut by it. */
export const PROGRESS_SLACK_MS = 60_000;

const NETWORK_SIGN =
  /\b(ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT)\b|unable to connect|connection error|fetch failed|network (?:error|is unreachable)|getaddrinfo|stream disconnected before completion/iu;

/** One transcript log line that is an error record (`<role>/error: <code>: <message>`), with its text after the colon. */
const ERROR_LINE = /^(?:\[[0-9:]+\] )?\w+\/error: (.*)$/u;
const TURN_LINE = /^(?:\[[0-9:]+\] )?\w+\/turn: (\w+)$/u;
const EVENT_LINE = /^(?:\[[0-9:]+\] )?\w+\/\w+: /u;

/** The newest events of a rendered transcript log, one string per event (continuation lines joined to their event). */
function events(log: string): readonly string[] {
  const out: string[] = [];
  for (const line of log.split('\n')) {
    if (EVENT_LINE.test(line) || out.length === 0) out.push(line);
    else out[out.length - 1] += `\n${line}`;
  }
  return out;
}

/** Whether the log holds an error record that names a network failure. */
export function hasNetworkSign(log: string): boolean {
  return events(log).some(event => {
    const error = ERROR_LINE.exec(event.split('\n')[0] ?? '');
    return error !== null && NETWORK_SIGN.test(error[1] ?? '');
  });
}

/**
 * Whether the turn ended in a way that only an outage explains: the NEWEST event is a network error (Claude), or the
 * newest turn marker is `started` with no end after it (Codex). Anything else is not provable, so no pick-up.
 */
export function endedDisorderly(log: string): boolean {
  const all = events(log).filter(event => event.trim() !== '');
  const newest = all.at(-1);
  if (newest === undefined) return false;
  const error = ERROR_LINE.exec(newest.split('\n')[0] ?? '');
  if (error !== null) return NETWORK_SIGN.test(error[1] ?? '');
  const marker = all.findLast(event => TURN_LINE.test(event.split('\n')[0] ?? ''));
  return marker !== undefined && TURN_LINE.exec(marker.split('\n')[0] ?? '')?.[1] === 'started';
}

/** Two DIFFERENT ferrets seen with a network sign inside {@link NETWORK_SIGN_WINDOW_MS}: the one trigger from transcripts. */
export class NetworkWitness {
  private readonly seen = new Map<string, number>();

  /** Notes a ferret's sign at `nowMs`; answers whether a second ferret's sign makes it two within a minute. */
  see(ferret: string, nowMs: number): boolean {
    for (const [id, at] of this.seen) if (nowMs - at > NETWORK_SIGN_WINDOW_MS) this.seen.delete(id);
    this.seen.set(ferret, nowMs);
    return this.seen.size >= 2;
  }
}

/** The provider host a ferret's harness talks to (its own fact, `HarnessFacts.apiHost`); none known = no test (the machine acts as before). */
export const providerHostsOf = (apiHost: string | undefined): readonly string[] =>
  apiHost === undefined ? [] : [apiHost];

/** The outage still open (no good test since it began), if any. */
export const openOutage = (outages: readonly Outage[]): Outage | undefined =>
  outages.findLast(o => o.until === undefined);

export const beginOutage = (outages: readonly Outage[], nowMs: number): readonly Outage[] =>
  openOutage(outages) === undefined ? [...outages, { since: nowMs, pickedUp: [] }].slice(-OUTAGES_KEPT) : outages;

export const endOutage = (outages: readonly Outage[], nowMs: number): readonly Outage[] =>
  outages.map(o => (o.until === undefined ? { ...o, until: Math.max(nowMs, o.since) } : o));

export const markPickedUp = (
  outages: readonly Outage[],
  since: number,
  ferrets: readonly string[],
): readonly Outage[] =>
  outages.map(o => (o.since === since ? { ...o, pickedUp: [...new Set([...o.pickedUp, ...ferrets])] } : o));

/** What a pick-up needs to know of one ferret, all read just now. */
export interface PickupCandidate {
  readonly id: string;
  readonly lead: boolean;
  readonly autonomous: boolean;
  readonly alive: boolean;
  /** When its model last wrote, or `undefined` when that could not be read. */
  readonly lastProgressMs: number | undefined;
  /** Whether its turn ended in a way only the outage explains ({@link endedDisorderly}). */
  readonly disorderly: boolean;
}

/** Why a ferret is not picked up; `undefined` = it is owed one. Anything not proved is a refusal. */
export function pickupRefusal(outage: Outage, c: PickupCandidate): string | undefined {
  if (outage.pickedUp.includes(c.id)) return 'it already got its pick-up for this outage';
  if (!c.autonomous) return 'it is a ferret a person drives';
  if (!c.alive) return 'it is not alive';
  if (c.lastProgressMs === undefined) return 'when it last made progress could not be read';
  if (c.lastProgressMs > outage.since + PROGRESS_SLACK_MS) return 'it made progress after the outage began';
  if (!c.disorderly) return 'its turn did not end in a way the outage explains';
  return undefined;
}

/** The ferrets owed a pick-up, leads first, then in id order. */
export function pickupOrder(outage: Outage, candidates: readonly PickupCandidate[]): readonly string[] {
  return candidates
    .filter(c => pickupRefusal(outage, c) === undefined)
    .toSorted((a, b) => Number(b.lead) - Number(a.lead) || a.id.localeCompare(b.id))
    .map(c => c.id);
}

/** The milliseconds of `[fromMs, toMs)` the outages cover (an open outage counts to `nowMs`). */
export function downMsBetween(outages: readonly Outage[], fromMs: number, toMs: number, nowMs: number): number {
  return outages.reduce((sum, o) => {
    const start = Math.max(o.since, fromMs);
    const end = Math.min(o.until ?? nowMs, toMs);
    return sum + Math.max(0, end - start);
  }, 0);
}
