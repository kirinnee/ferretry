import type { PairedDaemon } from '@ferretry/app';
import { RELAY_FALLBACK_LINE, RELAY_UNDETERMINED_LINE } from '../carriers/router.ts';
import type { ConnectionChoice } from './connection.ts';

/**
 * THE RELAY IS OFF ON PURPOSE, as the CURRENT accepted carrier publication says it.
 *
 * The set this device stores for a machine is what its latest `GET /v1/carriers` answer replaced (the write-back view):
 * "relay off" in it is the machine's own word that no relay is wanted, so a line saying a relay could not be reached
 * would blame something that was never dialled. The router is left exactly as it measures: this is a reading of the
 * stored record at the moment a line is drawn, never a latch, so the line is back the moment a later answer drops the
 * marker. A machine that is not stored says nothing about its relay, and a relay that is on keeps its warning.
 */
export const relayOffByChoice = (daemons: readonly PairedDaemon[], daemon: string): boolean =>
  daemons
    .find(candidate => candidate.daemon === daemon)
    ?.carriers.some(entry => (entry as { kind?: unknown } | null)?.kind === 'relay-off') === true;

/** The line the router measured, unless the machine's current publication says the relay is off on purpose. */
export const relayLineToSay = (
  line: string | undefined,
  daemons: readonly PairedDaemon[],
  daemon: string,
): string | undefined => (line === undefined || relayOffByChoice(daemons, daemon) ? undefined : line);

/** What the Connection card says instead, when a fallback's own sentence is dropped: true whichever way the relay got that way. */
export const RELAY_OFF_LINE = 'The relay is off by your choice, so this is the direct connection.';

/**
 * The measured connection, minus any sentence blaming a relay, while the current publication says the relay is off on
 * purpose (a walk begun before it said so can have left that sentence as the choice's reason).
 */
export function withoutRelayBlame(choice: ConnectionChoice | undefined, off: boolean): ConnectionChoice | undefined {
  if (!off || choice === undefined || choice.ok !== true) return choice;
  const reason = (choice as { readonly reason?: unknown }).reason;
  return reason === RELAY_FALLBACK_LINE || reason === RELAY_UNDETERMINED_LINE
    ? ({ ...choice, reason: RELAY_OFF_LINE } as ConnectionChoice)
    : choice;
}
