import { NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { clipAtWord, MAX_AGENDA_DETAIL_LENGTH } from './protocol.ts';
import { MAX_ROW_LENGTH, type StuckRow, stuckTitle } from './stuck-work.ts';

/** The entry of the one machine item every stuck task or agenda item is listed on (`standing`, keyed by it). */
export const STUCK_WORK_ENTRY = 'warden.stuck-work';

/** How many rows the item names: the oldest first, then a "…and N more." line, as the orphan list does. */
const MAX_LISTED_STUCK = 12;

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
  const subject = clipAtWord(stuckTitle(ordered), NOTICE_TITLE_LENGTH);
  const [first] = ordered;
  // One thing: its line comes first, in the box that is always whole, then what one can do. In the context it lay cut behind "More" on a phone.
  if (ordered.length === 1 && first !== undefined)
    return {
      subject,
      howToResolve: `${clipAtWord(first.line, MAX_ROW_LENGTH)} Tell the ferret to go on, or that it can drop it.`,
      why: 'Nobody below you moved it on.',
      context:
        'If the ferret has ended, start it again or tell its lead who takes it over. This goes away by itself when the work moves.',
    };
  return {
    subject,
    why: 'Nobody below you moved them on. Each line says what it is and who has it.',
    howToResolve:
      'Open the ferret in a line and tell it to go on, or that it can drop it. If it has ended, start it again or tell its lead who takes it over. A line goes away by itself when the work moves.',
    context: bodyOf(shown, ordered.length - shown.length),
  };
}
