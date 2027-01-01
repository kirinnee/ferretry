/**
 * A VIEW IS DRAWN IN THE MOMENT ITS CODE ARRIVES. A view suspends while its module loads, and React holds back what it draws for a finished
 * wait until 300 ms after the loader was shown, whatever the wait was. A page whose code is on this device needs some 20 ms, so every page
 * opened for the first time stood under a loader for 300 ms, and a page with a slot in it for twice that. An ordinary update is not held
 * back: the component that holds the `Suspense` asks for one when the module is there.
 */
import { useEffect, useState } from 'react';

type Loading = () => Promise<unknown> | undefined;

/** What a lazy view says of itself (`app/lazy.ts` of its plugin); a view that is no lazy one has nothing to wait for. */
const loadingOf = (view: unknown): Loading | undefined => (view as { readonly loading?: Loading } | undefined)?.loading;

/** Draws the calling component again when the last of `views` has loaded. A failed load is drawn too: its boundary says so. */
export function useDrawWhenLoaded(views: readonly unknown[]): void {
  const [, draw] = useState(0);
  // After every draw: what is still on its way is known only then, and a list of views may grow.
  useEffect(() => {
    const waits = views.map(view => loadingOf(view)?.()).filter(wait => wait !== undefined);
    if (waits.length === 0) return;
    let live = true;
    void Promise.allSettled(waits).then(() => {
      if (live) draw(count => count + 1);
    });
    return () => {
      live = false;
    };
  });
}
