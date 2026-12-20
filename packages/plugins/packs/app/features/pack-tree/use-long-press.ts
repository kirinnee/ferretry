/**
 * LONG-PRESS AND CONTEXT-MENU on one row: hold a finger on it for about half a second, or right-click it, and `onLong` runs
 * (the last-reported sheet). A press that moves away or lifts early is a plain tap. `consumed()` answers whether the press
 * that just ended was a long one, so the row's click handler can ignore the tap that follows a long press.
 */
import { type MouseEvent, type PointerEvent, useCallback, useEffect, useRef } from 'react';
import { shellClock } from '../../ui.ts';

export const LONG_PRESS_MS = 450;

export interface LongPressHandlers {
  readonly onPointerDown: (event: PointerEvent) => void;
  readonly onPointerUp: () => void;
  readonly onPointerLeave: () => void;
  readonly onPointerCancel: () => void;
  readonly onContextMenu: (event: MouseEvent) => void;
}

export function useLongPress(onLong: () => void): {
  readonly handlers: LongPressHandlers;
  readonly consumed: () => boolean;
} {
  const cancelTimer = useRef<(() => void) | undefined>(undefined);
  const fired = useRef(false);
  const latest = useRef(onLong);
  latest.current = onLong;
  const stop = useCallback(() => {
    cancelTimer.current?.();
    cancelTimer.current = undefined;
  }, []);
  useEffect(() => stop, [stop]);
  const handlers: LongPressHandlers = {
    onPointerDown: event => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      fired.current = false;
      stop();
      cancelTimer.current = shellClock.after(LONG_PRESS_MS, () => {
        fired.current = true;
        cancelTimer.current = undefined;
        latest.current();
      });
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    onContextMenu: event => {
      event.preventDefault();
      stop();
      fired.current = true;
      latest.current();
    },
  };
  const consumed = useCallback((): boolean => {
    const was = fired.current;
    fired.current = false;
    return was;
  }, []);
  return { handlers, consumed };
}
