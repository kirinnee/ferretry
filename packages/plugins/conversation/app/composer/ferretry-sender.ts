import { automaticSourceOf, splitFerretryNotice } from '@ferretry/core-mailbox/contract';
import { decidedLine, isToldLine } from '../chat/decided-line.ts';
import { openingSentences, saidToFerret } from '../chat/notice-words.ts';
import type { LedgerSendRecord } from '../chat/send-ledger.ts';

/**
 * Which part of Ferretry sent this, when the sender says it is Ferretry itself — as metadata, never read from the words. A line Ferretry worded
 * for the owner is one too: only what they decided ({@link decidedLine}) stands on their side.
 */
export const ferretryFeatureOf = (record: LedgerSendRecord | undefined): string | undefined => {
  const by = record?.queue?.by ?? record?.by;
  if (by?.kind === 'ferretry') return by.feature;
  const source = automaticSourceOf(by);
  if (source?.kind === 'ferretry') return source.part;
  return record !== undefined && isToldLine(record) && decidedLine(record) === undefined ? 'Agenda' : undefined;
};

/**
 * What the owner said to a call a ferret asked for (the kernel's `bypass.ts` words it, with the act in quotes): what the command answered stands
 * apart from it, behind "Show".
 */
const OWNER_SAID = /^The owner (?:allowed|said no to|(?:answered|closed) your request for) “/u;

export interface FerretryLine {
  readonly line: string;
  /** More words sit behind "Show": these. */
  readonly more?: string;
  /** It speaks to the ferret alone: one quiet line, headed by its part's name only. */
  readonly quiet?: true;
}

/**
 * What a person reads of a Ferretry message, and what sits behind "Show". Sentences stand whole, on as many lines as they take, and are never cut:
 * only what is no sentence (a list of steps, a command, printed output) is left to "Show", and a notice that speaks to the ferret alone, which
 * has one short sentence of its own.
 */
export function ferretryLine(text: string): FerretryLine {
  const short = saidToFerret(text);
  if (short !== undefined) return { line: short, more: text, quiet: true };
  if (OWNER_SAID.test(text)) {
    const { headline, details } = splitFerretryNotice(text);
    return { line: headline, ...(details === null ? {} : { more: details }) };
  }
  const line = openingSentences(text);
  return line === text.trim() ? { line } : { line, more: text };
}
