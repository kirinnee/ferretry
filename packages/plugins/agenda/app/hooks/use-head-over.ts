/**
 * HOW MUCH OF THE BOX THAT SCROLLS LIES UNDER THE HEAD that sticks at its top: written on that box as `--fy-head-over`, so that what sticks in a
 * document inside it (Board's row of a design's pages) stands under the head and never over its X. A title shown whole makes the head higher.
 * And how high that box is, `--fy-box-h`: the answers and the message box stand under it, so what sticks in it is never taller than what is seen of it.
 */
import { type RefObject, useLayoutEffect } from 'react';

export const useHeadOver = (head: RefObject<HTMLElement | null>): void => {
  useLayoutEffect(() => {
    const element = head.current;
    const box = element?.parentElement;
    if (element === null || box === null || box === undefined) return undefined;
    const say = (): void => {
      // Both are read before either is written: a write between them lays the whole page out twice, in the frame of a press.
      const [over, high] = [element.offsetHeight, box.clientHeight];
      box.style.setProperty('--fy-head-over', `${String(over)}px`);
      box.style.setProperty('--fy-box-h', `${String(high)}px`);
    };
    say();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(say);
    watch.observe(element, { box: 'border-box' });
    watch.observe(box);
    return () => watch.disconnect();
  }, [head]);
};
