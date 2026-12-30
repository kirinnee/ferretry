import { type RefObject, useEffect, useState } from 'react';

/**
 * WHETHER THIS ELEMENT IS DRAWN ON THE PAGE. On a phone the shell keeps every side panel mounted and hides all but the chosen
 * one, so "mounted" does not say that somebody sees it. An element in a hidden panel does not meet the viewport. It counts as
 * shown until the browser says otherwise, and always where there is nothing to ask.
 */
export function useOnShow(target: RefObject<Element | null>): boolean {
  const [shown, setShown] = useState(true);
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
