/**
 * WHAT A SWIPE DOES: left is Skip, right is Later. One small object, so a setting can replace it later (what left and right do, and the
 * default time); no answer is ever on it.
 */

import { SKIP_STAMP } from './deck-words.ts';
import { tomorrowNine } from './later-times.ts';

export type SwipeAct = 'skip' | 'later';

type Side = 'left' | 'right';

export type DeckActions = Record<Side, SwipeAct> & {
  /** When a Later with no other word comes back. */
  readonly laterAt: (now: Date) => Date;
};

export const DECK_ACTIONS: DeckActions = { left: 'skip', right: 'later', laterAt: tomorrowNine };

/** The words on the ground a card uncovers while the finger is down. */
export const STAMP: Record<SwipeAct, string> = { skip: SKIP_STAMP, later: 'Later' };
