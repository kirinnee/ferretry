/**
 * WHERE A LIST STOOD IN A SCROLLER IT SHARES: the side column scrolls as one box, so a short task shown in the place of a long list takes the
 * list's scroll with it. The place is noted while the list is on show and set again when it comes back.
 */
import { type RefObject, useLayoutEffect, useRef } from 'react';

const scrollerOf = (element: Element | null): HTMLElement | null => {
  for (let up = element?.parentElement ?? null; up !== null; up = up.parentElement) {
    if (/^(?:auto|scroll)$/u.test(getComputedStyle(up).overflowY)) return up;
  }
  return null;
};

/** `list` is anything inside the scroller; `shown` says whether the list is what the scroller shows now. */
export function useKeptPlace(list: RefObject<Element | null>, shown: boolean): void {
  const place = useRef(0);
  useLayoutEffect(() => {
    const scroller = shown ? scrollerOf(list.current) : null;
    if (scroller === null) return undefined;
    if (place.current > 0) scroller.scrollTop = place.current;
    const note = (): void => {
      place.current = scroller.scrollTop;
    };
    scroller.addEventListener('scroll', note, { passive: true });
    return () => scroller.removeEventListener('scroll', note);
  }, [list, shown]);
}
