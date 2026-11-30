import type { PairedDaemon } from '@ferretry/app';
import { z } from 'zod';
import { type RelayOffReason, RelayOffReasonSchema } from '../../contract/index.ts';
import { RELAY_FALLBACK_LINE, RELAY_UNDETERMINED_LINE } from '../carriers/router.ts';
import type { ConnectionChoice } from './connection.ts';

/**
 * WHY THE RELAY IS OFF, as the CURRENT accepted carrier publication says it.
 *
 * The set this device stores for a machine is what its latest `GET /v1/carriers` answer replaced (the write-back view).
 * Its `relay-off` entry carries the reason (docs/relay-protocol.md §13). ONLY `owner-off` hides a line: the operator
 * switched the relay off, so a line saying a relay could not be reached would blame something never dialled. The other
 * reasons keep the router's own line and add one sentence naming the real cause, and an entry with NO reason (an older
 * daemon) or one this reader does not know keeps the line as it is: a reader fails toward the warning.
 *
 * The router is left exactly as it measures: this is a reading of the stored record at the moment a line is drawn, never
 * a latch, so the line is back the moment a later answer drops the marker. A machine that is not stored says nothing
 * about its relay, and a relay that is on keeps its warning.
 */
const RelayOffEntrySchema = z.looseObject({ kind: z.literal('relay-off'), reason: RelayOffReasonSchema });

export const relayOffReason = (daemons: readonly PairedDaemon[], daemon: string): RelayOffReason | undefined => {
  for (const entry of daemons.find(candidate => candidate.daemon === daemon)?.carriers ?? []) {
    const parsed = RelayOffEntrySchema.safeParse(entry);
    if (parsed.success) return parsed.data.reason;
  }
  return undefined;
};

/** Is the relay off on purpose (the operator's own switch), so no line blames it? */
export const relayOffByChoice = (daemons: readonly PairedDaemon[], daemon: string): boolean =>
  relayOffReason(daemons, daemon) === 'owner-off';

/** The one sentence added to a kept warning, naming what really happened. */
export const RELAY_CAUSE_LINES: Readonly<Record<Exclude<RelayOffReason, 'owner-off'>, string>> = {
  'operator-disabled': 'Ferretry has switched its hosted relay off right now.',
  'discovery-failed': 'This machine could not read the hosted relay directory to find a relay.',
};

/** A kept warning, with the sentence naming the cause when the publication gave one. */
const lineWithCause = (line: string, reason: RelayOffReason | undefined): string =>
  reason === undefined || reason === 'owner-off' ? line : `${line} ${RELAY_CAUSE_LINES[reason]}`;

/** What the Connection card says instead, when a fallback's own sentence is dropped: true whichever way the relay got that way. */
export const RELAY_OFF_LINE = 'The relay is off by your choice, so this is the direct connection.';

/** The line the router measured: hidden when the owner switched the relay off, given its cause when another reason says. */
export const relayLineSaid = (line: string | undefined, reason: RelayOffReason | undefined): string | undefined =>
  line === undefined || reason === 'owner-off' ? undefined : lineWithCause(line, reason);

/** {@link relayLineSaid} for one stored machine. */
export const relayLineToSay = (
  line: string | undefined,
  daemons: readonly PairedDaemon[],
  daemon: string,
): string | undefined => relayLineSaid(line, relayOffReason(daemons, daemon));

/**
 * The measured connection, with its relay sentence matched to the current publication: swapped for the "off by your
 * choice" line when the owner switched the relay off (a walk begun before it said so can have left the blaming sentence
 * as the choice's reason), and given the cause for another reason. Anything else is untouched.
 */
export function withoutRelayBlame(
  choice: ConnectionChoice | undefined,
  reason: RelayOffReason | undefined,
): ConnectionChoice | undefined {
  if (reason === undefined || choice === undefined || choice.ok !== true) return choice;
  const said = (choice as { readonly reason?: unknown }).reason;
  if (said !== RELAY_FALLBACK_LINE && said !== RELAY_UNDETERMINED_LINE) return choice;
  return {
    ...choice,
    reason: reason === 'owner-off' ? RELAY_OFF_LINE : lineWithCause(said, reason),
  } as ConnectionChoice;
}
