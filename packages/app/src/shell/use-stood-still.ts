/**
 * NO PRESS BY CHANCE, for a button that lets something through and stands where things move: in a chat that grows while it is read, on an item whose
 * text folds open, in a window whose card reads something in. A press counts only when THAT button has stood where it is, as it is, ON TOP of everything, for
 * {@link STOOD_STILL}, and nothing of this kind was pressed anywhere in that time: two cards under one finger are one press at most, also when the second
 * comes to light because the first press closed a window over it.
 */
import { type RefObject, useCallback, useEffect, useRef } from 'react';

/** In ms; an object so a test can shorten it. */
export const STOOD_STILL = { ms: 500 };

/** How often the buttons are looked at. */
const LOOK_MS = 100;
/** Up to this is no move: some looks lift a button under the mouse and push it down under the press, 5 px in all. A button is 44 px high, so no other one comes under the finger. */
const MOVED_PX = 8;

interface Stood {
  /** Its CENTRE: a look that draws a pressed button a little smaller moves its edges, never its middle. */
  readonly x: number;
  readonly y: number;
  /** What it says, and whether it was off: "No" that becomes "Merge" in the same place is another button, and so is a "Merge" that comes free under the finger. */
  readonly words: string;
  readonly since: number;
}

/** When a button watched here was last pressed, in any card. */
let lastPress = Number.NEGATIVE_INFINITY;

/** Whether nothing lies over its middle: a dialog, a sheet, a menu, a prompt. A part that takes no press yet (`inert`) shows what holds it, and that is
 * no cover; but the page itself (or its one root) is what shows where a dialog has switched the whole page off, and that is one. */
const onTop = (button: Element, x: number, y: number): boolean => {
  const hit = document.elementFromPoint?.(x, y) ?? null;
  if (hit === null) return false;
  if (button.contains(hit)) return true;
  const { body, documentElement } = document;
  return hit.contains(button) && hit !== documentElement && hit !== body && hit.parentElement !== body;
};

/** Any press in a place of Requests, its Later and its X too: the next one waits. */
export function noteRequestPress(): void {
  lastPress = performance.now();
}

export interface StoodStill {
  /** Whether a press on this button counts now. */
  readonly may: (button: Element) => boolean;
  /** A press was let through: the next one, on any card, waits. */
  readonly pressed: () => void;
}

/**
 * Watches every button `buttons` names while `what` is given. `what` says what a press would do (the request and its version): when it changes, every
 * button starts its time anew, for the same button now does something else.
 */
export function useStoodStill(
  buttons: RefObject<() => Iterable<Element>>,
  what: string | undefined,
  /** How long, where a place counts its own time (the window). */
  ms?: number,
): StoodStill {
  const long = useRef(ms);
  long.current = ms;
  const stood = useRef(new Map<Element, Stood>());
  const look = useCallback((): void => {
    const now = performance.now();
    const next = new Map<Element, Stood>();
    for (const button of buttons.current()) {
      const { left, top, width, height } = button.getBoundingClientRect();
      const x = left + width / 2;
      const y = top + height / 2;
      const words = `${button.matches(':disabled, [aria-disabled="true"]') ? 'off ' : ''}${button.textContent ?? ''}`;
      const was = stood.current.get(button);
      // No size: nothing is laid out (a test), so nothing can lie over it.
      if (width > 0 && height > 0 && !onTop(button, x, y)) continue;
      const same =
        was !== undefined && was.words === words && Math.abs(x - was.x) <= MOVED_PX && Math.abs(y - was.y) <= MOVED_PX;
      // Kept from where it stood first, so many small moves are one move.
      next.set(button, same ? was : { x, y, words, since: now });
    }
    stood.current = next;
  }, [buttons]);
  useEffect(() => {
    if (what === undefined) return undefined;
    stood.current = new Map();
    look();
    const every = setInterval(look, LOOK_MS);
    return () => clearInterval(every);
  }, [what, look]);
  const may = useCallback(
    (button: Element): boolean => {
      look();
      const now = performance.now();
      const since = stood.current.get(button)?.since;
      const enough = long.current ?? STOOD_STILL.ms;
      return since !== undefined && now - since >= enough && now - lastPress >= enough;
    },
    [look],
  );
  return useRef<StoodStill>({ may, pressed: noteRequestPress }).current;
}

/** For tests: no button was pressed yet. */
export function forgetStoodPress(): void {
  lastPress = Number.NEGATIVE_INFINITY;
}
