/**
 * The session events that bring a sweep forward.
 *
 * The timer alone means a ferret that asked a question waits up to a whole interval before anyone
 * looks. Three events are worth reacting to at once: a turn ended (the ferret handed control back), a
 * question is waiting, and a pane died. Each is read from the daemon's own journal, so a trigger is a
 * fact this daemon recorded, never a claim from outside — except a harness hook's report (`wardenSignalTrigger` below),
 * which Ferrets has already tied to the ferret's own credential.
 *
 * A trigger only brings the SWEEP forward. The sweep is free; whether a flag then costs anything is the
 * triage's decision, under the same caps as a timed sweep.
 *
 * Pure: the event arrives as its journal type and data.
 */

import type { FerretSignalKind } from '@ferretry/core-ferrets/contract';
import type { WardenEventTrigger, WardenEventTriggers } from './protocol.ts';

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The trigger a journal event is, or `undefined` for every event that is not one. */
export function wardenEventTrigger(type: string, data: unknown): WardenEventTrigger | undefined {
  if (type === 'session.exited' || type === 'session.failed') return 'paneDied';
  if (type !== 'turn.state' || !isRecord(data)) return undefined;
  if (data.to === 'your-turn') return 'turnEnd';
  if (data.to === 'needs-input') return 'question';
  return undefined;
}

/** Whether the owner's settings react to this trigger. */
export function wardenTriggerEnabled(trigger: WardenEventTrigger, events: WardenEventTriggers): boolean {
  return events[trigger];
}

/**
 * The trigger a harness hook's report is (`ferret.signal`): a turn that ended and a compaction that began or finished
 * are "a turn ended" (the ferret handed control back, or is about to be quiet for a while); a permission prompt or an
 * idle wait is "a question is waiting". The owner's `events` settings therefore switch hook reports on and off with the
 * journal's own, and a hook never starts a sweep the owner turned off. Exhaustive: a new kind must be placed here.
 */
export function wardenSignalTrigger(kind: FerretSignalKind): WardenEventTrigger {
  switch (kind) {
    case 'turn-done':
    case 'compaction-start':
    case 'compaction-done':
      return 'turnEnd';
    case 'waiting-permission':
    case 'waiting-idle':
      return 'question';
  }
}
