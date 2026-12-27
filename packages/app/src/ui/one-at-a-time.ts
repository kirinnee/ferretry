/**
 * ONE CODE IS NEVER SENT TWICE. A paste, Enter and a button press, a double press and a slow answer all reach the same `run`,
 * and only the first one holds the place until its work has settled; the others are told they did not run. The place is a ref,
 * not state, so two presses inside one render still find it taken.
 */
import { useCallback, useRef } from 'react';

export type Ran<T> = { readonly ran: true; readonly value: T } | { readonly ran: false };

export function useOneAtATime(): <T>(work: () => Promise<T>) => Promise<Ran<T>> {
  const flying = useRef(false);
  return useCallback(async <T>(work: () => Promise<T>): Promise<Ran<T>> => {
    if (flying.current) return { ran: false };
    flying.current = true;
    try {
      return { ran: true, value: await work() };
    } finally {
      flying.current = false;
    }
  }, []);
}
