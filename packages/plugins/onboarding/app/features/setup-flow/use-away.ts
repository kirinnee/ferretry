/**
 * WHETHER THE MACHINE BEING SET UP IS AWAY, and how often it has come back: the closing page says that it does not answer instead of
 * "Checking…" without an end, and what the machine did not take is sent again by itself when it is back.
 */
import { useEffect, useRef, useState } from 'react';

/** Not online for this long without a break is away (the app's own number, `MACHINE_AWAY_MS`): a dial through the relay is often slower than a second. */
const AWAY_MS = 3_000;

export function useAway(online: boolean): { readonly away: boolean; readonly returns: number } {
  const [away, setAway] = useState(false);
  const [returns, setReturns] = useState(0);
  const was = useRef(false);
  useEffect(() => {
    if (online) {
      if (was.current) setReturns(count => count + 1);
      was.current = false;
      setAway(false);
      return;
    }
    const timer = setTimeout(() => {
      was.current = true;
      setAway(true);
    }, AWAY_MS);
    return () => clearTimeout(timer);
  }, [online]);
  return { away: away && !online, returns };
}
