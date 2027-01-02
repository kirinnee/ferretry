import { type AutomaticSource, automaticSourceOf } from '@ferretry/core-mailbox/contract';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import type { LedgerSendRecord } from './send-ledger.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

/** Whose script sent this, by the daemon's own record; `undefined` for a message a person typed, a ferret's and Ferretry's own. */
export const scriptBehind = (record: LedgerSendRecord | undefined): AutomaticSource | undefined =>
  automaticSourceOf(record?.queue?.by ?? record?.by);

/** Where a row's message comes from when nobody typed it: its own first line says so, or the record of the send it is. */
export const automaticOf = (entry: TranscriptEntry): AutomaticSource | undefined =>
  entry.automatic ?? scriptBehind(entry.kind === 'ledger' ? entry.ledger : entry.send);

/** The name such a message goes by: "Automatic · script of Nova". */
export const automaticLabel = (source: AutomaticSource): string => {
  if (source.kind === 'script') return `Automatic · script of ${displayCallsign(source.ferret)}`;
  if (source.kind === 'computer') return 'Automatic · script on this computer';
  return source.part === undefined ? 'Automatic · Ferretry' : `Automatic · Ferretry (${source.part})`;
};
