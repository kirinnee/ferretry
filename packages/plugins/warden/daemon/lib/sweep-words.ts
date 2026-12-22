/**
 * The sweep's pure wording and wire helpers, moved out of `sweep.ts` whole: the unwatched-fleet collapse, the words a clear and an
 * investigation cap are told in, the flags as the wire declares them, and two one-line readers. Nothing here reads a port or a clock.
 */
import type { WardenAnomaly } from './detect.ts';
import type {
  WardenCap,
  WardenLayerStatus,
  WardenLeaveDuration,
  WardenSpend,
  WardenAnomaly as WireWardenAnomaly,
  WardenStuckInboxFlag as WireWardenStuckInboxFlag,
  WardenStuckInputFlag as WireWardenStuckInputFlag,
} from './protocol.ts';
import { BACKOFF_CEILING_MS } from './backoff.ts';
import type { WardenLeftAlone } from './remedy.ts';
import type { WardenLayersInEffect } from './triage.ts';

/** Stable identity for the one fault "this daemon watches nothing" is. */
export const UNSUPERVISED_FLEET_KEY = 'daemon:no-monitor-subsystem';

/** Stable identity for the one fault "this daemon's liveness monitor has stopped seeing" is. */
export const STALLED_MONITOR_FLEET_KEY = 'daemon:liveness-stalled';

/** Why no ferret is watched, when that is the daemon's fault rather than any ferret's. */
export type WardenUnwatchedFleet = 'unsupervised' | 'stalled';

/**
 * Restate per-session `dead_monitor` anomalies as the ONE daemon-level fault they
 * are when no ferret CAN be watched: no monitor subsystem is mounted, or the
 * liveness monitor itself has stopped seeing (`WardenLivenessMonitor.stalled` —
 * a starved host whose ticks run late, or a tick blind to the whole fleet).
 *
 * WHY NOT JUST DROP THEM. Because a sweep over an unwatched fleet would then read
 * as clean, which is the exact failure this subsystem exists to prevent. Every
 * affected session id is carried on the single anomaly, so nothing is hidden — the
 * evidence is reported once, as one fault, instead of N times as N faults.
 *
 * WHY NOT PASS `hasLiveMonitor: true` INSTEAD. That would be a lie in the
 * dangerous direction twice over: it would report the fleet as watched, and it
 * would switch on the sus classifiers, which reason over a liveness ledger that
 * nothing updates. Verdicts from a frozen ledger are worse than no verdicts.
 *
 * The fingerprint of the collapsed anomaly is keyed on `fleetKey`, so it is stable
 * across sweeps and across changes in which sessions are running: escalating once
 * about a structural gap is right, and escalating every sweep is not. A fleet
 * anomaly is no one ferret's, so Jev is offered no act on it (`jevActsFor`).
 */
export function collapseUnwatchedFleet(
  anomalies: readonly WardenAnomaly[],
  unwatched: WardenUnwatchedFleet | undefined,
): readonly WardenAnomaly[] {
  if (unwatched === undefined) return anomalies;
  const unmonitored = anomalies.filter(anomaly => anomaly.kind === 'dead_monitor');
  if (unmonitored.length === 0) return anomalies;
  const affected = unmonitored.map(anomaly => anomaly.sessionId).toSorted();
  const anchor = unmonitored.find(anomaly => anomaly.sessionId === affected[0]) ?? unmonitored[0];
  const count = `${affected.length} active session${affected.length === 1 ? '' : 's'} unsupervised`;
  return [
    ...anomalies.filter(anomaly => anomaly.kind !== 'dead_monitor'),
    {
      kind: 'dead_monitor',
      // A required field, so it names the lowest affected id rather than nothing:
      // the fleet key above is what dedup and the fingerprint actually key on.
      sessionId: affected[0] as string,
      fleetKey: unwatched === 'unsupervised' ? UNSUPERVISED_FLEET_KEY : STALLED_MONITOR_FLEET_KEY,
      affectedSessionIds: affected,
      status: anchor?.status ?? 'running',
      detail:
        unwatched === 'unsupervised'
          ? `this daemon runs no per-session monitor subsystem, so no turn is watched — ${count}`
          : `this daemon's liveness monitor has seen no ferret for five minutes — the daemon or its host is stuck, not the ferrets — ${count}`,
    },
  ];
}

/** What the owner's "Leave it longer" choices last. `until_change` is bounded so nothing is forever. */
export const LEAVE_MS: Readonly<Record<WardenLeaveDuration, number>> = {
  '1h': 3_600_000,
  '4h': 4 * 3_600_000,
  until_change: 7 * 86_400_000,
};

/** A lifetime as a person reads it: minutes under an hour, hours otherwise. */
export function leftAloneFor(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours} h`;
}

/** How long a clear leaves the flag alone, in the actions list's words. */
export function leftAloneNote(subject: string | undefined, ttlMs: number, streak: number): string {
  if (subject === undefined) return `for ${leftAloneFor(ttlMs)}${streakNote(streak)}`;
  return `until its situation changes — a new turn or a different command — for ${leftAloneFor(BACKOFF_CEILING_MS)} at most`;
}

/** Why a clear lasts longer than the first one did. */
function streakNote(streak: number): string {
  return streak <= 0 ? '' : ` — cleared ${streak + 1} times in a row, so it is left alone longer each time`;
}

/** When a paced cap is back, as a person reads it: `07:00 UTC`. */
export function pacedUntilLabel(pacedUntil: string | undefined): string {
  return pacedUntil === undefined ? 'the next hour' : `${pacedUntil.slice(11, 16)} UTC`;
}

/** Whether a cap is reached only for this hour, not for the day. */
export function capPaced(spend: Pick<WardenSpend, 'capsPaced'>, cap: WardenCap): boolean {
  return (spend.capsPaced ?? []).includes(cap);
}

/** Why flags were left for the owner rather than investigated, in the run's own words. */
export function investigationsOffMessage(
  layers: WardenLayersInEffect,
  waiting: number,
  spend: Pick<WardenSpend, 'capsPaced' | 'pacedUntil'> = {},
): string {
  const flags = `${waiting} flag${waiting === 1 ? '' : 's'}${layers.jev.active ? ' Jev did not clear' : ''}`;
  const wait = waiting === 1 ? 'waits' : 'wait';
  switch (layers.llm.reason) {
    case 'no_login':
      return `no investigation login exists on this machine: ${flags} ${wait} for you until one is chosen in Settings › Warden`;
    case 'investigation_cap':
      return capPaced(spend, 'investigation')
        ? `this hour’s share of the investigation cap is spent: ${flags} ${wait} until ${pacedUntilLabel(spend.pacedUntil)}`
        : `today’s investigation cap is reached: ${flags} ${wait} for you until midnight UTC`;
    default:
      return `investigations are off: ${flags} ${wait} for you and nothing is spent on ${waiting === 1 ? 'it' : 'them'}`;
  }
}

/**
 * An anomaly as the wire declares it.
 *
 * The domain's own arrays are `readonly`, because a detector result must not be
 * editable by whoever reads it; the protocol's are not. Copying at the boundary
 * is the whole conversion — one place, so nothing downstream is tempted to widen
 * the domain type to match a serialization detail.
 */
/**
 * A view's flags on the wire: `input_stuck` and `inbox_stuck` each in its own optional field, never in
 * `anomalies`, which an older app parses against a closed list of kinds (`WardenStuckInputFlagSchema`,
 * `WardenStuckInboxFlagSchema`).
 */
export function wireFlags(anomalies: readonly WardenAnomaly[]): {
  readonly anomalies: WireWardenAnomaly[];
  readonly stuckInput?: WireWardenStuckInputFlag[];
  readonly stuckInbox?: WireWardenStuckInboxFlag[];
} {
  const stuck = anomalies.filter(anomaly => anomaly.kind === 'input_stuck');
  const inbox = anomalies.filter(anomaly => anomaly.kind === 'inbox_stuck');
  return {
    anomalies: anomalies
      .filter(anomaly => anomaly.kind !== 'input_stuck' && anomaly.kind !== 'inbox_stuck')
      .map(wireAnomaly),
    ...(stuck.length === 0
      ? {}
      : { stuckInput: stuck.map(anomaly => ({ ...wireAnomaly(anomaly), kind: 'input_stuck' as const })) }),
    ...(inbox.length === 0
      ? {}
      : { stuckInbox: inbox.map(anomaly => ({ ...wireAnomaly(anomaly), kind: 'inbox_stuck' as const })) }),
  };
}

function wireAnomaly(anomaly: WardenAnomaly): WireWardenAnomaly {
  const { affectedSessionIds, ledger, ...rest } = anomaly;
  return {
    ...rest,
    ...(affectedSessionIds === undefined ? {} : { affectedSessionIds: [...affectedSessionIds] }),
    ...(ledger === undefined ? {} : { ledger: { ...ledger } }),
  };
}

/** Whether the owner switched Jev on and its cap — the day's, or this hour's share — has switched it off. */
export function jevCapped(layer: WardenLayerStatus): boolean {
  return layer.configured && layer.reason === 'jev_cap';
}

/** What a leftover close left alone, for the owner: each pid and the closed reason, never a command line. */
export function leftAloneSentence(leftAlone: readonly WardenLeftAlone[]): string {
  if (leftAlone.length === 0) return '';
  return ` Left alone: ${leftAlone.map(browser => `pid ${browser.pid} (${browser.why.replaceAll('-', ' ')})`).join(', ')}.`;
}
