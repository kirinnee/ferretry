import { useRouter } from '@ferretry/app';
import { type RefObject, useLayoutEffect, useRef } from 'react';

/**
 * ANOTHER TAB OPENS AT ITS TOP. The tabs of a project share the page's one scrolling box, so a link far down the Overview opened the
 * next tab wherever the person stood.
 *
 * Only another history entry AND another tab moves the page. The first drawing, a read that lands, and a tab that another plugin gives
 * a moment later stay on their entry, so a reload keeps its place. Back and Forward come here too, before the shell (an outer layout
 * effect, so a later one) puts back the place that entry was left at.
 */
export const useTabOpensAtTop = (page: RefObject<HTMLElement | null>, tab: string): void => {
  const { entryKey } = useRouter();
  const last = useRef({ entryKey, tab });
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { entryKey, tab };
    if (before.entryKey !== entryKey && before.tab !== tab && page.current !== null) page.current.scrollTop = 0;
  }, [entryKey, page, tab]);
};
