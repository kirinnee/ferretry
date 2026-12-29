import { type RefObject, useEffect } from 'react';

/**
 * A press that opens a part below the content would show nothing on a phone (it opens under the buttons and the message box): its beginning comes into
 * view. Only the page's own scrolling box moves: `scrollIntoView` would also move the boxes that must never scroll (the fixed shell, the column), and
 * the content above does not move, because only a part that stands BELOW it is scrolled to.
 */
export function useBringIntoView(open: boolean, body: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const first = open ? body.current : null;
    if (first === null || first === undefined) return;
    for (let node = first.parentElement; node !== null; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow !== 'auto' && overflow !== 'scroll') continue;
      const delta = first.getBoundingClientRect().top - node.getBoundingClientRect().top - 12;
      if (delta > 0) node.scrollTop += delta;
      return;
    }
  }, [open, body]);
}
