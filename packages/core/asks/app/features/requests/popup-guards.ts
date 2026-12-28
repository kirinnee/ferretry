/**
 * THE WINDOW THAT COMES BY ITSELF MUST NEVER STEAL A PRESS (owner order, 11:27 AM Dec 28: every request is a pop-up). Two guards, both
 * about time, both kept here so a test can shorten them:
 *
 * - IT WAITS FOR A PAUSE IN TYPING. Only a short pause (`pauseMs`) after the last key, in any field of any page, lets a card open; the
 *   cursor then STAYS where it was (the window takes no focus), so a key typed a moment later still goes into the message box.
 *   A microphone or a call does not hold it back: nothing is approved by voice.
 * - ITS BUTTONS ARE DEAD FOR A MOMENT. A card that has just been drawn takes no press for `liveAfterMs`, so a finger that was on its
 *   way to something else, or a double press, answers nothing. The count starts again for EVERY card (number 2 that takes the place of
 *   number 1 under the same finger gets its own half second).
 */
import { useEffect, useState } from 'react';

/**
 * The two times, in ms. An object so a test can shorten them, the way `TAP_WAIT` is. `pauseMs: Infinity` is "somebody types without a
 * pause": no card ever opens by itself (the quiet bar says so), which is how the rows of the old press-only rule still run.
 */
export const POPUP = { pauseMs: 2_000, liveAfterMs: 500 };

let lastKeyAt = Number.NEGATIVE_INFINITY;
let lastPressAt = Number.NEGATIVE_INFINITY;
let listening = 0;
const heardKey = (): void => {
  lastKeyAt = Date.now();
};
const heardPress = (): void => {
  lastPressAt = Date.now();
};

/** How long after a press here a person's own change still counts as made here. */
export const OWN_PRESS_WINDOW_MS = 15_000;

/** Whether the person pressed or typed on THIS device within the window before `now`: only then is a change of theirs "made here". */
export const pressedHere = (now: number): boolean => now - Math.max(lastKeyAt, lastPressAt) <= OWN_PRESS_WINDOW_MS;

/** The time since the last key was typed anywhere in this page (Infinity before any). */
export const quietFor = (now: number): number => now - lastKeyAt;

const MAX_TIMER_MS = 2 ** 31 - 1;
const isQuiet = (now: number): boolean => Number.isFinite(POPUP.pauseMs) && quietFor(now) >= POPUP.pauseMs;

/** Counts keys while a host is mounted: `keydown` and `input` in the capture phase see every field, whatever stops them later. */
function listenToKeys(): () => void {
  if (listening++ === 0) {
    window.addEventListener('keydown', heardKey, true);
    window.addEventListener('input', heardKey, true);
    window.addEventListener('pointerdown', heardPress, true);
  }
  return () => {
    if (--listening === 0) {
      window.removeEventListener('keydown', heardKey, true);
      window.removeEventListener('input', heardKey, true);
      window.removeEventListener('pointerdown', heardPress, true);
    }
  };
}

/**
 * Whether a card may open now: true once nobody has typed for `pauseMs`. While `wanted` is false it costs nothing; while it is true and
 * somebody is typing it asks again when the pause would be over.
 */
export function useTypingPause(wanted: boolean): boolean {
  const [quiet, setQuiet] = useState(() => isQuiet(Date.now()));
  useEffect(listenToKeys, []);
  useEffect(() => {
    if (!wanted) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => {
      if (isQuiet(Date.now())) setQuiet(true);
      else {
        setQuiet(false);
        timer = setTimeout(check, Math.min(POPUP.pauseMs - quietFor(Date.now()) + 20, MAX_TIMER_MS));
      }
    };
    check();
    return () => clearTimeout(timer);
  }, [wanted]);
  return quiet;
}

/** False for `liveAfterMs` after `key` appears (a card's own key), true after. Used to make the card's content inert for that time. */
export function useLiveAfter(key: string | undefined): boolean {
  const [liveKey, setLiveKey] = useState<string | undefined>();
  useEffect(() => {
    if (key === undefined) return;
    const timer = setTimeout(() => setLiveKey(key), POPUP.liveAfterMs);
    return () => clearTimeout(timer);
  }, [key]);
  return key !== undefined && liveKey === key;
}

/** For tests: forget every key and press heard so far (they are module state, shared by every test of a file). */
export function forgetKeysAndPresses(): void {
  lastKeyAt = Number.NEGATIVE_INFINITY;
  lastPressAt = Number.NEGATIVE_INFINITY;
}
