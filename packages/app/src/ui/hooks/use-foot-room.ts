import { type RefObject, useLayoutEffect } from 'react';

const ATTRIBUTE = 'data-window-at-foot';
const ROOM = '--window-foot';

/**
 * A window that comes by itself (`<Dialog modal={false}>`) stands at the foot of a page that stays in use. A page too short to scroll would then
 * hold whatever is under it until the window is put away, and nothing says so. While it stands, `<html data-window-at-foot>` and
 * `--window-foot` (how far up from the foot of the screen it reaches) let the page's scroller be that much longer (`dialog.css`), so
 * every control can be scrolled out from under it.
 */
export function useFootRoom(open: boolean, panel: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = panel.current;
    if (!open || element === null) return undefined;
    const root = document.documentElement;
    const measure = (): void => {
      // Where the panel is laid out, not where it is drawn: it slides in, and would be measured lower than it comes to stand.
      const host = element.offsetParent;
      const top = element.offsetTop + (host instanceof HTMLElement ? host.offsetTop : 0);
      const reach = Math.max(0, window.innerHeight - top);
      root.style.setProperty(ROOM, `${reach}px`);
    };
    measure();
    root.setAttribute(ATTRIBUTE, '');
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
      root.removeAttribute(ATTRIBUTE);
      root.style.removeProperty(ROOM);
    };
  }, [open, panel]);
}
