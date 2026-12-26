/**
 * NO MESSAGE BY ACCIDENT WHEN BOXES CHANGE. An item is answered with Enter, it closes, and another box stands at the same place with other
 * words in it: the same Enter, still held down, or a second one a moment later, would send those. So for half a second after a box came to
 * the front, and until a held key was let go, Enter does nothing in it.
 */
import { type KeyboardEvent, useCallback, useLayoutEffect, useRef } from 'react';

/** How long a box takes no Enter after it came to the front. */
export const ENTER_PAUSE_MS = 500;

/** `turn` names what is in front now; `atFirst`: the first one counts too (an item that was opened by a key). For `onKeyDownCapture`. */
export function useEnterPause(turn: string, atFirst: boolean, now: () => number = Date.now) {
  const seen = useRef<string | null>(atFirst ? null : turn);
  const until = useRef(0);
  const held = useRef(false);
  const clock = useRef(now);
  clock.current = now;
  useLayoutEffect(() => {
    if (seen.current === turn) return;
    seen.current = turn;
    until.current = clock.current() + ENTER_PAUSE_MS;
    held.current = true;
  }, [turn]);
  return useCallback((event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    const early = clock.current() < until.current;
    if (!early && !event.repeat) held.current = false;
    if (!early && !held.current) return;
    event.preventDefault();
    event.stopPropagation();
  }, []);
}
