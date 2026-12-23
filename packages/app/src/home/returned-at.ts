import { useEffect, useState } from 'react';
import { useComputerBack } from './computer-back.ts';

/**
 * WHEN THIS PLACE WAS LAST BROUGHT BACK: when it opened, when the computer came back after a gap, or when the tab was shown again.
 * An answer read before that (more than a few seconds, `answeredNow`) is an old answer: the place says "reading" with what it drew,
 * and reads again, until a fresh answer is in. It starts no read of its own.
 */
export function useReturnedAt(now: () => number = Date.now): number {
  const [at, setAt] = useState(now);
  useComputerBack(() => setAt(now()));
  useEffect(() => {
    const wake = (): void => {
      if (document.visibilityState !== 'hidden') setAt(now());
    };
    document.addEventListener('visibilitychange', wake);
    return () => document.removeEventListener('visibilitychange', wake);
  }, [now]);
  return at;
}
