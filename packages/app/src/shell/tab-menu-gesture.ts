/**
 * HOW A TAB OPENS ITS MENU: right-click (`contextmenu`, which Android also sends on a long press), a held finger (a dwell timer, for
 * iOS), and the Menu key or Shift+F10 on a focused tab. A drift past a few pixels is a scroll, not a press; and the click a
 * long press ends with is swallowed so it cannot also select the tab. One set of timers serves every tab of the row.
 */
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useCallback, useEffect, useRef } from 'react';

const LONG_PRESS_MS = 500;
const MOVE_CANCEL_PX = 10;
const CLICK_SUPPRESS_MS = 700;

export type OpenTabMenu = (key: string, x: number, y: number, trigger: HTMLElement) => void;

export interface TabMenuGesture {
  readonly onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerEnd: () => void;
  readonly onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  /** True when the key opened the menu (the caller then skips its own key handling). */
  readonly onMenuKey: (event: KeyboardEvent<HTMLElement>) => boolean;
}

export function useTabMenuGesture(open: OpenTabMenu): (key: string) => TabMenuGesture {
  const openRef = useRef(open);
  openRef.current = open;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const firedAt = useRef(0);
  /** When the dwell TIMER (not a right-click) last opened the menu, so the contextmenu that follows on Android does not open it twice. */
  const timerFiredAt = useRef(0);
  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return useCallback(
    (key: string): TabMenuGesture => {
      const fire = (x: number, y: number, trigger: HTMLElement): void => {
        firedAt.current = performance.now();
        openRef.current(key, x, y, trigger);
      };
      return {
        onContextMenu: event => {
          event.preventDefault();
          cancel();
          // A long press that already opened the menu by its timer must not open it a second time here.
          if (timerFiredAt.current !== 0 && performance.now() - timerFiredAt.current < CLICK_SUPPRESS_MS) return;
          fire(event.clientX, event.clientY, event.currentTarget);
        },
        onPointerDown: event => {
          if (event.pointerType === 'mouse') return;
          cancel();
          const { clientX: x, clientY: y, currentTarget } = event;
          start.current = { x, y };
          timer.current = setTimeout(() => {
            timer.current = null;
            if (start.current === null) return;
            fire(x, y, currentTarget);
            timerFiredAt.current = firedAt.current;
          }, LONG_PRESS_MS);
        },
        onPointerMove: event => {
          const from = start.current;
          if (
            from !== null &&
            (Math.abs(event.clientX - from.x) > MOVE_CANCEL_PX || Math.abs(event.clientY - from.y) > MOVE_CANCEL_PX)
          )
            cancel();
        },
        onPointerEnd: cancel,
        onClickCapture: event => {
          if (firedAt.current !== 0 && performance.now() - firedAt.current < CLICK_SUPPRESS_MS) {
            event.preventDefault();
            event.stopPropagation();
            firedAt.current = 0;
          }
        },
        onMenuKey: event => {
          if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return false;
          event.preventDefault();
          const box = event.currentTarget.getBoundingClientRect();
          fire(box.left + Math.min(32, box.width / 2), box.bottom, event.currentTarget);
          return true;
        },
      };
    },
    [cancel],
  );
}
