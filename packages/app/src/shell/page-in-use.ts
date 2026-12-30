/**
 * THIS PAGE MUST NOT BE LOADED ANEW BY ITSELF: something runs in it that a load would end and that nothing brings back (a voice call, a request window with
 * something typed in it). What runs says so here while it runs; only a load nobody pressed for asks (`takes-new-app.ts`). A person's own press on Reload is never held.
 */
import { useLayoutEffect } from 'react';

let holds = 0;

export const isPageInUse = (): boolean => holds > 0;

/** Holds the page while `runs` and while what calls this is mounted. */
export function useHoldsPage(runs: boolean): void {
  useLayoutEffect(() => {
    if (!runs) return undefined;
    holds += 1;
    return () => {
      holds -= 1;
    };
  }, [runs]);
}
