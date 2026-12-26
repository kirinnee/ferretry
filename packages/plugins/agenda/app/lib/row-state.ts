/**
 * WHERE ONE ROW OF THE AGENDA STANDS, in plain words and always in words (a colour only repeats them): the same reading as the list's groups
 * and the chip's counts (`group-asks.ts`), said on the row itself.
 */

import type { AskRow } from '../../contract/index.ts';
import { pacificMoment } from './ask-time.ts';
import { groupOf } from './group-asks.ts';

export interface RowState {
  readonly words: string;
  /** The badge's tone; none for a row nobody has to look at. */
  readonly tone?: 'accent' | 'ok' | undefined;
}

const CLOSED: Readonly<Record<Exclude<AskRow['state'], 'open'>, RowState>> = {
  answered: { words: 'Answered', tone: 'ok' },
  dismissed: { words: 'Not needed' },
  archived: { words: 'Archived' },
};

/** The word for a row that is over, in the quiet line of a row under Done: "answered", "not needed", "archived". */
export const closedWord = (state: Exclude<AskRow['state'], 'open'>): string => CLOSED[state].words.toLowerCase();

/** `from`: the ferret's name, for a row that rests with it. */
export const rowState = (
  row: Pick<AskRow, 'state' | 'type' | 'waiting' | 'snoozedUntil'>,
  from: string | undefined,
): RowState => {
  if (row.state !== 'open') return CLOSED[row.state];
  switch (groupOf(row)) {
    case undefined:
      return { words: 'Topic' };
    case 'needs-you':
      return { words: 'Needs you', tone: 'accent' };
    case 'answers':
      return { words: 'New answer', tone: 'ok' };
    case 'later':
      return { words: row.snoozedUntil === undefined ? 'Later' : `Later, until ${pacificMoment(row.snoozedUntil)}` };
    case 'info':
      return { words: 'To read' };
    default:
      return { words: `With ${from ?? 'the ferret'}` };
  }
};
