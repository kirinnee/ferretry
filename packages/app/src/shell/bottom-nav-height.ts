import { type RefObject, useLayoutEffect } from 'react';

/**
 * THE PHONE'S BOTTOM BAR PUBLISHES ITS OWN HEIGHT as `--bottom-nav-h` on the document, the way the try banner publishes
 * `--try-banner-h`. A surface fixed to the window (core's action toast) cannot know how much room the bar takes — it grows with the
 * home-indicator inset and the text size — so it reads this and sits that much higher: it clears the bar AND whatever bar of keys
 * the page ends in (the terminal's), never covering a tap target. Gone with the bar, and 0 while the keyboard hides it.
 */
export function useBottomNavHeight(bar: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = bar.current;
    if (element === null) return;
    const root = document.documentElement;
    const publish = (): void => root.style.setProperty('--bottom-nav-h', `${element.offsetHeight}px`);
    publish();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(publish);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--bottom-nav-h');
    };
  }, [bar]);
}
