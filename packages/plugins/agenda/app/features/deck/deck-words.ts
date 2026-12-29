/** The words the deck puts on screen, in one place so a rename is one edit. */

/** Right, where Later cannot be. */
export const ONLY_SKIP = 'Only Skip here';
/** A swipe whose card was rewritten while the finger was down. */
export const CHANGED = 'This changed. Look again.';

/** What a side of the finger does on one card. */
export type DeckSide = 'skip' | 'later' | 'next' | 'nothing';
