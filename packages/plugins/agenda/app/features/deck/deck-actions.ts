/**
 * WHAT A SWIPE DOES: left is Skip, right is Later. One small object, so a setting can replace it later (what left and right do, and the
 * default time); no answer is ever on it.
 */

import { SKIP_STAMP } from './deck-words.ts';
import { laterUntil, type SortPreferences } from '../../lib/sort-preferences.ts';

type SwipeAct = 'skip' | 'later' | 'nothing';

type Side = 'left' | 'right';

type DeckActions = Record<Side, SwipeAct> & {
  /** When a Later with no other word comes back. */
  readonly laterAt: (now: Date) => Date;
};

/** The two swipes and the default time, from THIS device's settings (`lib/sort-preferences.ts`), read live on every render. */
export const deckActions = (preferences: SortPreferences): DeckActions => ({
  left: preferences.left,
  right: preferences.right,
  laterAt: now => laterUntil(preferences.later, now),
});

/** The words on the ground a card uncovers while the finger is down. */
export const STAMP: Record<SwipeAct, string> = { skip: SKIP_STAMP, later: 'Later', nothing: 'Does nothing' };
