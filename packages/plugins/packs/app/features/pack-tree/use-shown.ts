import { type RefObject, useEffect, useState } from 'react';

/**
 * WHETHER THIS PANEL IS ON SCREEN. The shell mounts every side panel and hides the ones whose tab is not open (and, on a phone,
 * all but one), so "mounted" says nothing about being looked at. An element that is hidden (`display: none`, a closed tab)
 * does not intersect the viewport; one that is drawn does. Without an observer to ask, the panel is taken to be shown.
 * Until the first answer a panel that CAN be asked is not shown, so a hidden one never starts work on mount.
 */
export function useShown(target: RefObject<Element | null>): boolean {
  const [shown, setShown] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = target.current;
    if (element === null || typeof IntersectionObserver === 'undefined') return undefined;
    const watch = new IntersectionObserver(entries => {
      const latest = entries.at(-1);
      if (latest !== undefined) setShown(latest.isIntersecting);
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, [target]);
  return shown;
}
