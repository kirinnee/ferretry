/**
 * READ AHEAD: a part that is mounted before anybody opened it, so that it stands filled at the press (the Options menu of a ferret). Under
 * {@link ReadAhead} a read is asked for only where this device keeps nothing of it; when the part is opened, everything is asked again.
 *
 * It waits until the page is quiet, and a person who asked their browser to save data gets nothing ahead.
 */
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';

const Ahead = createContext(false);

export function ReadAhead({ ahead, children }: { readonly ahead: boolean; readonly children: ReactNode }) {
  return <Ahead.Provider value={ahead}>{children}</Ahead.Provider>;
}

/** Whether the calling part is only being made ready: nobody looks at it yet. */
export const useAhead = (): boolean => useContext(Ahead);

/** What of the browser this needs; Safari has no `requestIdleCallback`, so a plain wait stands in. */
interface Idle {
  readonly requestIdleCallback?: (run: () => void, options?: { readonly timeout: number }) => number;
  readonly cancelIdleCallback?: (handle: number) => void;
  readonly navigator?: { readonly connection?: { readonly saveData?: boolean } };
}

/** How long a page is left alone after it opened, and the longest wait for a quiet moment after that. */
export const SETTLE_MS = 1_200;
const LONGEST_MS = 3_000;

export const savesData = (scope: Idle = globalThis as Idle): boolean => scope.navigator?.connection?.saveData === true;

/** Runs `then` in a quiet moment after the page has settled; the returned function takes it back. */
export const whenQuiet = (then: () => void, scope: Idle = globalThis as Idle): (() => void) => {
  let handle: number | undefined;
  const timer = setTimeout(() => {
    if (scope.requestIdleCallback === undefined) then();
    else handle = scope.requestIdleCallback(then, { timeout: LONGEST_MS });
  }, SETTLE_MS);
  return () => {
    clearTimeout(timer);
    if (handle !== undefined) scope.cancelIdleCallback?.(handle);
  };
};

/** `true` from the first quiet moment on this subject; never for a person who saves data. */
export function useQuietMoment(subject: string): boolean {
  const [quietFor, setQuietFor] = useState<string>();
  useEffect(() => (savesData() ? undefined : whenQuiet(() => setQuietFor(subject))), [subject]);
  return quietFor === subject;
}
