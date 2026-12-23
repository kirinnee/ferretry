import { useEffect, useState } from 'react';
import { ANSWERED_NOW_MS, useComputerBack } from './computer-back.ts';

/**
 * THE EARLIEST MOMENT AN ANSWER MAY HAVE BEEN ASKED FOR AND STILL BE OF NOW. A place compares it with when its read LEFT, not with
 * when it was answered: a read that was out while something changed may say what was so before.
 *
 * - It opens, or the tab is shown again: a few seconds back (`ANSWERED_NOW_MS`), because what changed meanwhile was still heard.
 * - The computer came back after its link was down: that moment, with no tolerance. The feed has no memory, so what changed during the
 *   gap was heard by nobody, however short it was.
 *
 * It never moves back. An older answer keeps its lines, the place says "reading" and reads again. This starts no read of its own.
 */
export function useAnswersSince(now: () => number = Date.now): number {
  const [since, setSince] = useState(() => now() - ANSWERED_NOW_MS);
  useComputerBack(before => setSince(held => Math.max(held, before)), now);
  useEffect(() => {
    const wake = (): void => {
      if (document.visibilityState !== 'hidden') setSince(held => Math.max(held, now() - ANSWERED_NOW_MS));
    };
    document.addEventListener('visibilitychange', wake);
    return () => document.removeEventListener('visibilitychange', wake);
  }, [now]);
  return since;
}

/** Whether the answer of a read that left at `leftAt` is of now ({@link useAnswersSince}); a read that never answered well is not. */
export const isOfNow = (leftAt: number | undefined, since: number): boolean => leftAt !== undefined && leftAt >= since;
