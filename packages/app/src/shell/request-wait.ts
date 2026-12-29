/**
 * A PAGE THE PERSON MUST FINISH FIRST. While one stands on the screen (the last steps of a pairing: "Add a passkey"), no request opens its window over it by
 * itself: its buttons could not be pressed, and a new device cannot say yes before it has its passkey. The request waits in the bar, a tap on it opens it at
 * once, and it opens by itself as soon as the page is left.
 */
import { useEffect, useSyncExternalStore } from 'react';

let pages = 0;
const heard = new Set<() => void>();
const move = (by: 1 | -1): void => {
  pages += by;
  for (const tell of heard) tell();
};
const subscribe = (tell: () => void): (() => void) => {
  heard.add(tell);
  return () => heard.delete(tell);
};
const stands = (): boolean => pages > 0;

/** This page must be finished before a request opens by itself. `false`: it draws nothing now, so nothing waits for it. */
export function useRequestsWait(waits = true): void {
  useEffect(() => {
    if (!waits) return undefined;
    move(1);
    return () => move(-1);
  }, [waits]);
}

/** Whether such a page stands on the screen. */
export const useRequestsMustWait = (): boolean => useSyncExternalStore(subscribe, stands, stands);
