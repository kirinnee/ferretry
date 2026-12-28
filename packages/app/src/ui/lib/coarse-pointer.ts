/**
 * Whether the main pointer is a finger (a phone or tablet). A field that takes the focus by itself raises the phone's keyboard, which
 * makes the window shorter; so on such a screen a menu or a picker never focuses its search field on opening: the person taps it.
 */
export function coarsePointer(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;
}
