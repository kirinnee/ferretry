/**
 * THE SEAM between the deck and the ask page (docs/agenda.md "Answer quickly"). A card IS the ask page of that item. The deck never
 * answers for it: a swipe is only Skip (nothing sent) or Later (the page's own snooze), and a pressed answer goes out through the
 * page's own path. So the seam is small: what the page reads (one fact), and how a press ended.
 */

import type { PostedAnswer } from '../../lib/ask-answers.ts';
import type { Onward } from '../../hooks/use-next-item.ts';

/** Puts the item off until `until` (an instant), or brings it back (`null`). */
export type LaterAct = (until: string | null) => Promise<PostedAnswer>;

/** What the page tells the deck, as ONE fact so an id never pairs with another item's version or Later. */
export interface DeckFact {
  readonly id: string;
  /** The version the page shows; a swipe is put off only for the version the finger saw. */
  readonly version: string;
  /** The Later the machine takes for this item; `null` where it cannot (a notice, an agenda round). */
  readonly later: LaterAct | null;
  /**
   * What a NEW press takes from the page, at that instant: its live act. `null` = the page has none (refused, no fallback);
   * `'changed'` = the page already draws another version than this fact. The deck keeps exactly the act it took for the bar's
   * Undo and Change, so a newer render never repoints it.
   */
  readonly capture: () => LaterAct | null | 'changed';
}

import type { Sent } from '../../lib/answer-words.ts';

export interface AskDeckSeam {
  readonly facts: (fact: DeckFact) => void;
  /** The card's own menu puts off the item it shows, at the version it shows, through the deck (its lock, bar, Change and Undo). Absent in a test seam. */
  readonly laterAt?: ((seen: Pick<DeckFact, 'id' | 'version'>, at: Date) => void) | undefined;
  /** A pressed answer is about to go: `false` when the deck is busy with another act (then nothing is sent), else the deck locks until it is on this device. */
  readonly onSending: (id: string) => boolean;
  /** The answer is on this device (or the machine has it, where nothing is kept here): the card leaves and the bar says what was pressed. */
  readonly onSent: (id: string, sent?: Sent) => void;
  /** Typed words went and the card STAYS, for the next line is about it too: the lock opens, and the owner goes on when he wants. */
  readonly onStays?: ((id: string) => void) | undefined;
  /** The way on from a card that stays: the next card, by its title. */
  readonly onward?: (() => Onward) | undefined;
  /** The machine refused it: the card stays, with the page's own words, and the lock opens. */
  readonly onRefused: (id: string) => void;
  /** The owner took the answer back before it was sent (Not needed, Undo): the card comes again. */
  readonly onUndone?: ((id: string) => void) | undefined;
  /** Nobody knows whether it arrived: the card stays and says so, and the lock opens. */
  readonly onUnknown: (id: string) => void;
}
