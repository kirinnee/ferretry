import { NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { clipAtWord, MAX_AGENDA_DETAIL_LENGTH } from './protocol.ts';
import { MAX_ROW_LENGTH, type StuckRow, stuckTitle } from './stuck-work.ts';

/** The entry of the machine item the stuck rows no ferret can be named for are listed on (`standing`, keyed by it). */
export const STUCK_WORK_ENTRY = 'warden.stuck-work';

/** The entry of one ferret's own "Stuck work" item (`warden.stuck-work:<ferret>`); without a ferret, the machine's. */
export const stuckEntryOf = (ferret?: string): string =>
  ferret === undefined ? STUCK_WORK_ENTRY : `${STUCK_WORK_ENTRY}:${ferret}`;

/** How many rows the item names: the oldest first, then a "…and N more." line, as the orphan list does. */
const MAX_LISTED_STUCK = 12;

/** What the one machine item says: its wording, restated whole every sweep (`AsksApi.standing`). */
export interface StuckItem {
  readonly subject: string;
  readonly why: string;
  readonly howToResolve: string;
  readonly context: string;
}

/** Why nobody has to press anything for it. */
const GOES_AWAY = 'A thing leaves this item by itself when its work moves.';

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
  // The page shows `howToResolve` first, then `why`, both whole, then the context, which a phone cuts when it is long.
  if (ordered.length === 1 && first !== undefined)
    return {
      subject,
      howToResolve: clipAtWord(first.line, MAX_ROW_LENGTH),
      why: 'Tell the ferret to go on, or that it can drop it.',
      context: GOES_AWAY,
    };
  return {
    subject,
    howToResolve: 'Tell each ferret to go on, or that it can drop it.',
    why: GOES_AWAY,
    context: bodyOf(shown, ordered.length - shown.length),
  };
}
