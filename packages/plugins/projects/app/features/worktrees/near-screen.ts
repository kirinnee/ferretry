import { useEffect, useState } from 'react';

/** How far outside the window a repository is already read, so a slow scroll meets rows that are there: about half a screen. */
const NEAR = '400px';

/**
 * WHETHER THIS ELEMENT IS ON THE SCREEN, OR NEARLY. A project of a hundred repositories draws a hundred groups and shows five: only
 * those five are worth asking the computer for. Until the first answer an element that can be asked is not near, so nothing far down
 * is read on mount; without an observer to ask (a test window) everything counts as near.
 *
 * The answer's second half goes on the element as its `ref`: a group that hid itself and comes back is a new element, watched anew.
 */
export function useNearScreen(): readonly [near: boolean, watched: (element: Element | null) => void] {
  const [element, setElement] = useState<Element | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (element === null || typeof IntersectionObserver === 'undefined') return undefined;
    const watch = new IntersectionObserver(
      entries => {
        const latest = entries.at(-1);
        if (latest !== undefined) setNear(latest.isIntersecting);
      },
      // The page scrolls inside its own box, and a margin counts only around the box that is asked.
      { root: element.closest('[data-project-detail]'), rootMargin: NEAR },
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, [element]);
  return [near, setElement];
}
