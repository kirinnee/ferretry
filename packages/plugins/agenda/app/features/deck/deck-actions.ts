/**
 * WHAT A SWIPE DOES: left is Skip, right is Later. One small object, so a setting can replace it later (what left and right do, and the
 * default time); no answer is ever on it.
 */

import { laterStamp, SKIP_STAMP } from './deck-words.ts';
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

/** "Later: tomorrow 9 AM" breaks only after the colon: the kind on one line, the when (its spaces held together) on the next, even in a narrow strip. */
const twoLines = (text: string): string => {
  const [head = '', ...rest] = text.split(': ');
  return `${head}: ${rest.join(': ').replaceAll(' ', '\u00a0')}`;
};

/** The words on the ground a card uncovers while the finger is down: Later says WHEN (the usual time from Settings), as Skip says it stays open. */
export const stamp = (act: SwipeAct, at: Date): string =>
  act === 'skip' ? twoLines(SKIP_STAMP) : act === 'later' ? twoLines(laterStamp(at, new Date())) : 'Does nothing';
