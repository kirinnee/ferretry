import { useCallback, useRef } from 'react';

/** How long a thing that has just been drawn takes no answering press: a finger that was on its way to what stood there before presses nothing. */
const STILL_MS = 500;

/**
 * Whether what is drawn here has stood still for half a second, read at the press (never a state of its own, so a press that comes right after
 * the first paint is judged by the clock and not by a render that has not happened yet). The same half second every other card of the program waits.
 */
export function useStoodStill(): () => boolean {
  const drawnAt = useRef(performance.now());
  return useCallback(() => performance.now() - drawnAt.current >= STILL_MS, []);
}
