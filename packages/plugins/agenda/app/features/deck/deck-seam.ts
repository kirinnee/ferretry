/**
 * THE SEAM between the deck and the ask page (docs/agenda.md "Sort quickly"). A card IS the ask page of that item, so the page
 * tells the deck what it has read and what it draws, and the deck presses an answer through the page's own path — the same one a
 * button takes, so the file-in-box sentence, the round's etag and the item's version are never a second copy.
 */

import type { DeckFacts } from './swipe-rules.ts';
import type { HeldAnswer } from './undo-hold.ts';

/** What the page lets the deck press. */
interface DeckHandle {
  /**
   * Presses the answer `key` (drawn with the words `label`) as a SWIPE would: the page hands the send to the deck's undo window.
   * `false` when nothing was held: the label is not the one the finger saw, something is in the message box, or an answer is already
   * on its way.
   */
  readonly answer: (key: string, label: string) => boolean;
}

export interface AskDeckSeam {
  /** The page reports what it read, on every change of it. */
  readonly facts: (id: string, facts: DeckFacts) => void;
  /** The page puts its handle here while it is mounted. */
  readonly handle: { current: DeckHandle | null };
  /** Who the answer goes to, for "Sent: Home server". */
  readonly where: string;
  /**
   * Puts a swiped answer of card `id` into the undo window and moves on to the next card. Whatever brings it back (Undo, a refusal,
   * "maybe") brings the card back too.
   */
  readonly hold: (id: string, held: HeldAnswer) => void;
  /** Sends the answer that waits in the window, at once, before a button on this card answers at once. */
  readonly flush: () => void;
  /** A button on a card that may not be swiped answered at once: the deck keeps this card until the machine has it. */
  readonly onSending: (id: string) => void;
  /** The machine took that answer: the deck moves to the next card. */
  readonly onSent: (id: string) => void;
  /** The machine refused it: the card stays, with the page's own words. */
  readonly onRefused: (id: string) => void;
}
