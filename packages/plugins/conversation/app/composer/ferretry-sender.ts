import { decidedLine, isToldLine } from '../chat/decided-line.ts';
import type { LedgerSendRecord } from '../chat/send-ledger.ts';

/**
 * Which part of Ferretry sent this, when the sender says it is Ferretry itself — as metadata, never read from the words. A line Ferretry worded
 * for the owner is one too: only what they decided ({@link decidedLine}) stands on their side.
 */
export const ferretryFeatureOf = (record: LedgerSendRecord | undefined): string | undefined => {
  const by = record?.queue?.by ?? record?.by;
  if (by?.kind === 'ferretry') return by.feature;
  return record !== undefined && isToldLine(record) && decidedLine(record) === undefined ? 'Agenda' : undefined;
};

/** The one line a person reads of a Ferretry message, and whether more words sit behind "Show". */
export function ferretryLine(text: string): { readonly line: string; readonly long: boolean } {
  const lines = text
    .split('\n')
    .map(candidate => candidate.trim())
    .filter(candidate => candidate !== '');
  const first = lines[0] ?? '';
  const line = first.length > 140 ? `${first.slice(0, 139).trimEnd()}…` : first;
  return { line, long: lines.length > 1 || first.length > 140 };
}
