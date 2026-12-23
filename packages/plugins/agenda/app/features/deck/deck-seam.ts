/**
 * THE SEAM between the deck and the ask page (docs/agenda.md "Sort quickly"). A card IS the ask page of that item, so the page
 * tells the deck what it has read and what it draws, and the deck presses an answer through the page's own path — the same one a
 * button takes, so typed words, the file-in-box sentence and a round's etag are never a second copy.
 */

import type { HeldAnswer } from './undo-hold.ts';
import type { DeckFacts } from './swipe-rules.ts';

/** What the page lets the deck press. */
export interface DeckHandle {
  /**
   * Presses the card's answer `key` as a SWIPE would: the page takes the words from its message box and hands the send to the deck's
   * undo window. `false` when nothing was held (the page said why on the card: a file in the box, words still needed).
   */
  readonly answer: (key: string) => boolean;
}

export interface AskDeckSeam {
  /** The page reports what it read, on every change of it. */
  readonly facts: (id: string, facts: DeckFacts) => void;
  /** The page puts its handle here while it is mounted. */
  readonly handle: { current: DeckHandle | null };
  /**
   * Puts a swiped answer of card `id` into the undo window and moves on to the next card. Whatever brings it back (Undo, a refusal,
   * "maybe") brings the card back too, then calls the page's own `restore` (the words go back into the box).
   */
  readonly hold: (id: string, held: HeldAnswer) => void;
  /** Who the answer goes to, for "Sent: Home server". */
  readonly where: string;
  /** A card whose buttons send at once was taken by the machine: the deck moves to the next card. */
  readonly onSent: (id: string) => void;
}
