/**
 * NO PRESS BY CHANCE, for a button that lets something through and stands where things move: in a chat that grows while it is read, on an item whose
 * text folds open, in a window whose card reads something in. A press counts only when THAT button has stood where it is, as it is, ON TOP of everything, for
 * {@link STOOD_STILL}, and nothing of this kind was pressed anywhere in that time: two cards under one finger are one press at most, also when the second
 * comes to light because the first press closed a window over it.
 *
 * A FINGER THAT GOES ON PRESSING NEVER GETS THROUGH. A press that came too soon is noted too, on whatever card it fell, and after either the next one waits
 * {@link AFTER_PRESS} times as long: who stops and looks gets through, who presses on starts the time anew with every press. An answer that gives nothing
 * (No) does not wait for that: it is there at any time.
 */
import { type RefObject, useCallback, useEffect, useRef } from 'react';

/** In ms; an object so a test can shorten it. */
export const STOOD_STILL = { ms: 500 };

/** After any press the next one waits this many times {@link STOOD_STILL}: one second. */
const AFTER_PRESS = 2;

/** How often the buttons are looked at. */
const LOOK_MS = 100;
/** Up to this is no move: some looks lift a button under the mouse and push it down under the press, 5 px in all. A button is 44 px high, so no other one comes under the finger. */
export const MOVED_PX = 8;

interface Stood {
  /** Its CENTRE: a look that draws a pressed button a little smaller moves its edges, never its middle. */
  readonly x: number;
  readonly y: number;
  /** What it says, whose question it answers, and whether it was off: "No" that becomes "Merge" in the same place is another button, and so is a "Merge" that comes free under the finger. A button that
   * waits only for the person's own typing (`data-waits-for-typing`) is the same one before and after: who pastes a password and presses Enter meant it. */
  readonly words: string;
  readonly since: number;
}

/** When a button watched here was last pressed, in any card. */
let lastPress = Number.NEGATIVE_INFINITY;
/** When one last came too soon, so that nothing was sent. */
let lastEarly = Number.NEGATIVE_INFINITY;

/** Whether nothing lies over its middle: a dialog, a sheet, a menu, a prompt. A part that takes no press yet (`inert`) shows what holds it, and that is
 * no cover; but the page itself (or its one root) is what shows where a dialog has switched the whole page off, and that is one. */
export const onTop = (button: Element, x: number, y: number): boolean => {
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

/** A press that came too soon, or fell where a yes may come next: the next one that lets something through waits for it. */
export function noteEarlyPress(): void {
  lastEarly = performance.now();
}

export interface StoodStill {
  /**
   * Whether a press on this button counts now. Asked only for a press: one that does not count is noted, and the next one waits for it. `givesNothing`: an
   * answer that lets nothing through waits only for its own half second.
   */
  readonly may: (button: Element, givesNothing?: boolean) => boolean;
  /** Whether nothing of this kind was pressed a moment ago: all that a press needs which lets nothing through. */
  readonly quiet: () => boolean;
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
  /** How many times that long a button must have stood: where a card comes by itself under a finger, more than once. */
  times = 1,
): StoodStill {
  const long = useRef(ms);
  long.current = ms;
  const many = useRef(times);
  many.current = times;
  const stood = useRef(new Map<Element, Stood>());
  const look = useCallback((): void => {
    const now = performance.now();
    const next = new Map<Element, Stood>();
    for (const button of buttons.current()) {
      const { left, top, width, height } = button.getBoundingClientRect();
      const x = left + width / 2;
      const y = top + height / 2;
      const version = button.closest('[data-press-version]')?.getAttribute('data-press-version') ?? '';
      const isOff =
        button.matches(':disabled, [aria-disabled="true"]') && !button.hasAttribute('data-waits-for-typing');
      const words = `${isOff ? 'off ' : ''}${button.textContent ?? ''}\n${version}`;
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
    // Nothing to count (a test).
    if ((long.current ?? STOOD_STILL.ms) === 0) return undefined;
    const every = setInterval(look, LOOK_MS);
    return () => clearInterval(every);
  }, [what, look]);
  const quiet = useCallback((): boolean => performance.now() - lastPress >= (long.current ?? STOOD_STILL.ms), []);
  const may = useCallback(
    (button: Element, givesNothing = false): boolean => {
      look();
      const still = long.current ?? STOOD_STILL.ms;
      const now = performance.now();
      const since = stood.current.get(button)?.since;
      const counts =
        since !== undefined &&
        quiet() &&
        (givesNothing
          ? now - since >= still
          : now - since >= many.current * still && now - Math.max(lastPress, lastEarly) >= AFTER_PRESS * still);
      if (!counts) noteEarlyPress();
      return counts;
    },
    [look, quiet],
  );
  return useRef<StoodStill>({ may, quiet, pressed: noteRequestPress }).current;
}

/** How long after the finger left a click may still come (a touch hands it in a moment later). */
const CLICK_COMES_MS = 80;

/**
 * THE PRESS THAT NO BUTTON GETS: the finger goes down on a button, the page moves it away, and the browser gives the click to whatever holds both places. Nothing is
 * pressed then, and nobody hears of it. `onSlipped` is told, only where the BUTTON went: a finger that slides off on purpose is silent, as ever.
 */
export function useSlippedPress(onSlipped: () => void): {
  readonly down: (button: Element) => void;
  /** A click came to one of the buttons: it has its own answer. */
  readonly clicked: () => void;
} {
  const told = useRef(onSlipped);
  told.current = onSlipped;
  const stop = useRef<() => void>(() => undefined);
  useEffect(() => () => stop.current(), []);
  return useRef({
    clicked: () => stop.current(),
    down: (button: Element) => {
      stop.current();
      const from = button.getBoundingClientRect();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const up = (): void => {
        const to = button.getBoundingClientRect();
        const middle = (box: DOMRect): readonly [number, number] => [
          box.left + box.width / 2,
          box.top + box.height / 2,
        ];
        const [x, y] = middle(from);
        const [nowX, nowY] = middle(to);
        const hasMoved = Math.abs(nowX - x) > MOVED_PX || Math.abs(nowY - y) > MOVED_PX;
        stop.current();
        if (hasMoved) timer = setTimeout(() => told.current(), CLICK_COMES_MS);
      };
      // A scroll takes the finger away from the page (`pointercancel`): that was no press.
      const away = (): void => stop.current();
      document.addEventListener('pointerup', up, true);
      document.addEventListener('pointercancel', away, true);
      stop.current = () => {
        clearTimeout(timer);
        document.removeEventListener('pointerup', up, true);
        document.removeEventListener('pointercancel', away, true);
      };
    },
  }).current;
}

/** For tests: no button was pressed yet. */
export function forgetStoodPress(): void {
  lastPress = Number.NEGATIVE_INFINITY;
  lastEarly = Number.NEGATIVE_INFINITY;
}
