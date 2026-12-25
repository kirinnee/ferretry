import { clipAtWord, MAX_AGENDA_DETAIL_LENGTH, MAX_AGENDA_SUBJECT_LENGTH } from './protocol.ts';
import { type StuckRow, stuckTitle } from './stuck-work.ts';

/** The entry of the one machine item every stuck task or agenda item is listed on (`standing`, keyed by it). */
export const STUCK_WORK_ENTRY = 'warden.stuck-work';

/** How many rows the item names: the oldest first, then a "…and N more." line, as the orphan list does. */
const MAX_LISTED_STUCK = 12;

/** The longest one row may be: a longer row gives way at a word, so a few rows always fit. */
const MAX_ROW_LENGTH = 300;

/** What the one machine item says: its wording, restated whole every sweep (`AsksApi.standing`). */
export interface StuckItem {
  readonly subject: string;
  readonly why: string;
  readonly howToResolve: string;
  readonly context: string;
}

const bodyOf = (rows: readonly string[], hidden: number): string =>
  [...rows, ...(hidden > 0 ? [`…and ${String(hidden)} more.`] : [])].join('\n');

/**
 * The stuck tasks and agenda items as ONE item (the same way the orphan list is one item). `undefined` closes it. Quiet: it
 * never buzzes the phone, and a row leaves it the moment its thing moves.
 */
export function stuckItem(rows: readonly StuckRow[]): StuckItem | undefined {
  if (rows.length === 0) return undefined;
  const ordered = [...rows].sort(
    (left, right) => left.since.localeCompare(right.since) || left.key.localeCompare(right.key),
  );
  const shown = ordered.slice(0, MAX_LISTED_STUCK).map(row => `- ${clipAtWord(row.line, MAX_ROW_LENGTH)}`);
  while (shown.length > 1 && bodyOf(shown, ordered.length - shown.length).length > MAX_AGENDA_DETAIL_LENGTH)
    shown.pop();
  const one = ordered.length === 1;
  return {
    subject: clipAtWord(stuckTitle(ordered.length), MAX_AGENDA_SUBJECT_LENGTH),
    why: one
      ? 'Its ferret was reminded and did not move it, and its lead was told. Nothing happens to it until somebody acts.'
      : 'Their ferrets were reminded and did not move them, and their leads were told. Nothing happens to them until somebody acts.',
    howToResolve:
      'For each one: open it to see where it stands, ask its ferret what is in the way, hand it to another ferret, or close it if it is no longer needed. A row leaves this item by itself once its thing moves.',
    context: bodyOf(shown, ordered.length - shown.length),
  };
}
