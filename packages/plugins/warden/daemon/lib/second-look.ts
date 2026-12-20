/**
 * THE SECOND LOOK: a "stuck" flag reaches the owner only if it stood on TWO sweeps in a row.
 *
 * A stuck-command or stuck-thinking flag is a reading of a moment: on a loaded host a build, a test run or a slow tool call
 * can look wedged for one sweep and be fine on the next (six owner notices in ten minutes, every one of them a ferret that
 * was working or idle with background shells — 19 Dec, load 90). A real wedge stands. So the first sweep that sees one
 * only REMEMBERS it; the sweep after that, if it still stands, may tell the owner. The flag itself, Jev and the investigations are
 * untouched: this guards only what lands on a person's agenda.
 *
 * Pure: no IO, no clock, no globals.
 */

import type { WardenAnomaly, WardenAnomalyKind } from './detect.ts';

/** The flags that are a reading of a moment, and so need a second look before a person is told. */
const SECOND_LOOK_KINDS: ReadonlySet<WardenAnomalyKind> = new Set<WardenAnomalyKind>([
  'sus_subprocess',
  'sus_thinking',
]);

/** One episode: the ferret, the kind, and what the detector says the episode is about (the stuck command, the stalled turn). */
const keyOf = (anomaly: Pick<WardenAnomaly, 'sessionId' | 'kind' | 'subject'>): string =>
  `${anomaly.sessionId}|${anomaly.kind}|${anomaly.subject ?? ''}`;

/** What one sweep's second look decided. */
export interface SecondLook {
  /** The flags the owner may be told about: every other kind, and each stuck flag that stood on the previous sweep too. */
  readonly confirmed: readonly WardenAnomaly[];
  /** The stuck flags seen THIS sweep, to be remembered for the next one. A flag that vanished is forgotten. */
  readonly seen: readonly string[];
}

/** Hold back every stuck flag the previous sweep had not already seen. `previous` unread (`undefined`) holds back all of them. */
export function secondLook(found: readonly WardenAnomaly[], previous: readonly string[] | undefined): SecondLook {
  const before = new Set(previous ?? []);
  const seen = found.filter(anomaly => SECOND_LOOK_KINDS.has(anomaly.kind)).map(keyOf);
  return {
    confirmed: found.filter(anomaly => !SECOND_LOOK_KINDS.has(anomaly.kind) || before.has(keyOf(anomaly))),
    seen: [...new Set(seen)],
  };
}
