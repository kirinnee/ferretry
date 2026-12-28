/**
 * HOW MUCH OF THE BOX THAT SCROLLS LIES UNDER THE HEAD that sticks at its top: written on that box as `--fy-head-over`, so that what sticks in a
 * document inside it (Board's row of a design's pages) stands under the head and never over its X. A title shown whole makes the head higher.
 */
import { type RefObject, useLayoutEffect } from 'react';

export const useHeadOver = (head: RefObject<HTMLElement | null>): void => {
  useLayoutEffect(() => {
    const element = head.current;
    const box = element?.parentElement;
    if (element === null || box === null || box === undefined) return undefined;
    const say = (): void => box.style.setProperty('--fy-head-over', `${String(element.offsetHeight)}px`);
    say();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(say);
    watch.observe(element, { box: 'border-box' });
    return () => watch.disconnect();
  }, [head]);
};
