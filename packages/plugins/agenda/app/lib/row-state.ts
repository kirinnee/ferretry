/**
 * WHERE ONE ROW OF THE AGENDA STANDS, in plain words and always in words (a colour only repeats them): the same reading as the list's groups
 * and the chip's counts (`group-asks.ts`), said on the row itself.
 */

import { viewerMoment } from '@ferretry/app';
import type { AskRow } from '../../contract/index.ts';
import { groupOf } from './group-asks.ts';

export interface RowState {
  readonly words: string;
  /** The badge's tone; none for a row nobody has to look at. */
  readonly tone?: 'accent' | 'ok' | undefined;
}

/** A notice that only told, once the owner has seen it: open or over, there was nothing to answer. */
const SEEN: RowState = { words: 'Seen' };

const CLOSED: Readonly<Record<Exclude<AskRow['state'], 'open'>, RowState>> = {
  answered: { words: 'Answered', tone: 'ok' },
  dismissed: { words: 'Not needed' },
  archived: { words: 'Archived' },
};

/** `from`: the ferret's name, for a row that rests with it. */
export const rowState = (
  row: Pick<AskRow, 'state' | 'type' | 'waiting' | 'snoozedUntil' | 'told' | 'noticeAs' | 'gotIt'>,
  from: string | undefined,
): RowState => {
  if (row.noticeAs === 'seen' || (row.told === true && row.state === 'answered')) return SEEN;
  if (row.state !== 'open') return CLOSED[row.state];
  switch (groupOf(row)) {
    case undefined:
      return { words: 'Topic' };
    case 'needs-you':
      return { words: 'Needs you', tone: 'accent' };
    case 'answers':
      return { words: 'New answer', tone: 'ok' };
    case 'later':
      return { words: row.snoozedUntil === undefined ? 'Later' : `Later, until ${viewerMoment(row.snoozedUntil)}` };
    case 'info':
      return { words: 'To read' };
    default:
      // An item of the ferret's that still asks something and waits on it: he wrote to it, and it is on it.
      return {
        words: row.type === 'agenda' ? `You asked, ${from ?? 'the ferret'} is on it` : `With ${from ?? 'the ferret'}`,
      };
  }
};
