/**
 * WHAT THE AGENDA CHIP ABOVE THE COMPOSER SAYS: how many of this ferret's open items stand in each group of the list it opens. It counts the
 * GROUPS THE LIST DRAWS (`groupAsks`) and nothing else, so the chip and the list never disagree: every row stands in one part.
 *
 * Drawn on the chip (`shown`) is only what needs the owner and what a ferret wrote on an item already answered. What rests (with the ferret,
 * put off, to read) is not counted there: it stands in the list and in the chip's spoken name. With nothing but resting items the first of
 * them is drawn, so the way into the list stays.
 *
 * The parts are in the list's order, so what needs the owner is said first and is the last to be left out on a narrow screen. An urgent item is
 * said in words too, never by the dot's colour alone.
 */

import type { AskGroup, GroupId } from './group-asks.ts';
import { countLabel } from './places.ts';

interface ChipPart {
  readonly id: GroupId;
  /** The number alone: all a phone has room for beside the name. */
  readonly number: string;
  readonly text: string;
}

export interface ChipCount {
  readonly parts: readonly ChipPart[];
  /** The parts drawn on the chip. */
  readonly shown: readonly ChipPart[];
  /** `urgent`: an item asks for the owner now; `needs`: something waits on the owner; `quiet`: nothing does. */
  readonly tone: 'urgent' | 'needs' | 'quiet';
}

/** What follows the number. */
const WORDS: Readonly<Record<GroupId, (count: string) => string>> = {
  'needs-you': count => (count === '1' ? 'needs you' : 'need you'),
  answers: count => (count === '1' ? 'new answer' : 'new answers'),
  waiting: () => 'with the ferret',
  later: () => 'later',
  info: () => 'to read',
};

/** `cut`: more pages wait behind the rows that were read, so every number is a floor and says `n+`. */
export const chipCount = (groups: readonly AskGroup[], cut: boolean): ChipCount => {
  const mine = groups.find(group => group.id === 'needs-you')?.rows ?? [];
  const urgent = mine.filter(row => row.urgency === 3).length;
  const parts = groups.map(({ id, rows }) => {
    const number = countLabel(rows.length, cut);
    const more = id === 'needs-you' && urgent > 0 ? `, ${countLabel(urgent, cut)} urgent` : '';
    return { id, number, text: `${number} ${WORDS[id](number)}${more}` };
  });
  const awake = parts.filter(part => part.id === 'needs-you' || part.id === 'answers');
  return {
    parts,
    shown: awake.length > 0 ? awake : parts.slice(0, 1),
    tone: urgent > 0 ? 'urgent' : mine.length > 0 ? 'needs' : 'quiet',
  };
};
