import { splitFerretryNotice } from '@ferretry/core-mailbox/contract';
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

/**
 * What the owner said to a call a ferret asked for (the kernel's `bypass.ts` words it, with the act in quotes): it is about what THEY did, so it is
 * never cut. Other lines that begin alike hold more than that, such as the Warden's with a whole command: they stay one quiet line.
 */
const OWNER_SAID = /^The owner (?:allowed|said no to|(?:answered|closed) your request for) “/u;

export interface FerretryLine {
  readonly line: string;
  /** More words sit behind "Show": these. */
  readonly more?: string;
  /** It is read whole, on as many lines as it takes. */
  readonly whole?: true;
}

/** The one line a person reads of a Ferretry message, and what sits behind "Show". */
export function ferretryLine(text: string): FerretryLine {
  if (OWNER_SAID.test(text)) {
    const { headline, details } = splitFerretryNotice(text);
    return { line: headline, whole: true, ...(details === null ? {} : { more: details }) };
  }
  const lines = text
    .split('\n')
    .map(candidate => candidate.trim())
    .filter(candidate => candidate !== '');
  const first = lines[0] ?? '';
  const line = first.length > 140 ? `${first.slice(0, 139).trimEnd()}…` : first;
  return lines.length > 1 || first.length > 140 ? { line, more: text } : { line };
}
