/**
 * WHAT SORT QUICKLY ADDS TO AN ITEM'S OWN HEAD. An opened item is the same page wherever it is opened from: the deck draws no head and
 * no card of its own, it hands the page's one head line where in the row the owner is, and what else can be pressed there.
 */
import { createContext, type ReactNode } from 'react';

export interface DeckHead {
  /** "1/2" for the eye, "1 of 2" for a screen reader. */
  readonly at: number;
  readonly of: number;
  /** Skip, where it is a button. */
  readonly tools: ReactNode;
  /** What the clock says on hover: the arrow key that does the same. */
  readonly laterTitle: string;
  /** Something is on its way, or the item is new for half a second: all but the X is inert, so a thumb cannot act on what it has not seen. */
  readonly still: boolean;
}

export const DeckHeadContext = createContext<DeckHead | undefined>(undefined);
