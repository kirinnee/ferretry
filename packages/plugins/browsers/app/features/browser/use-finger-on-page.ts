/**
 * WHAT ONE FINGER ON THE LIVE PAGE MEANS. The page is a picture, and a finger used to be sent as a held mouse button: a tap clicked, but
 * a drag only marked text, so on a phone everything below the first screen was out of reach.
 *
 * The press now waits until the finger has said what it is. Up or down is a scroll and nothing is pressed. A tap, a sideways drag (a
 * slider) and a finger that rests (press and hold) are the mouse they always were, from the place where the finger came down.
 */
import { type PointerEvent as ReactPointerEvent, useEffect, useRef } from 'react';

/** How far a finger moves before it is a drag and not a tap that slid. */
const TAP_PX = 8;
/** How long a finger rests before it is a press that is held. */
const HOLD_MS = 400;

type FingerEvent = ReactPointerEvent<HTMLElement>;

interface Finger {
  readonly start: FingerEvent;
  /** The page it came down on: a press that comes later never lands on another one. */
  readonly page: string | undefined;
  /** `waiting` until it has said what it is; `over` when nothing more is made of it until it is lifted. */
  readonly state: 'waiting' | 'scrolling' | 'over';
  readonly at: number;
  readonly hold: ReturnType<typeof setTimeout>;
}

export interface FingerOnPage {
  /** Each answers whether the finger was taken here; if not, the event is a mouse as before. */
  readonly down: (event: FingerEvent, alone: boolean) => boolean;
  readonly move: (event: FingerEvent) => boolean;
  readonly up: (event: FingerEvent) => boolean;
}

export function useFingerOnPage(page: {
  readonly shown: () => string | undefined;
  readonly press: (start: FingerEvent) => void;
  /** `pixels` on this screen, below zero for the older end of the page, at the place where the finger came down. */
  readonly scroll: (start: FingerEvent, pixels: number) => void;
}): FingerOnPage {
  const pageRef = useRef(page);
  pageRef.current = page;
  const fingerRef = useRef<Finger | null>(null);

  /** Hands the waiting finger over as a held mouse button. False when the page under it is another one by now: then it is over. */
  const press = (): boolean => {
    const finger = fingerRef.current;
    if (finger?.state !== 'waiting') return false;
    clearTimeout(finger.hold);
    if (finger.page !== pageRef.current.shown()) {
      fingerRef.current = { ...finger, state: 'over' };
      return false;
    }
    fingerRef.current = null;
    pageRef.current.press(finger.start);
    return true;
  };
  useEffect(
    () => () => {
      if (fingerRef.current !== null) clearTimeout(fingerRef.current.hold);
      fingerRef.current = null;
    },
    [],
  );

  return {
    down: (event, alone) => {
      const finger = fingerRef.current;
      // A second finger: the first is the mouse again, as it was, or stops scrolling; the second is the mouse.
      if (!alone) {
        if (!press() && finger !== null) fingerRef.current = { ...finger, state: 'over' };
        return false;
      }
      // One still remembered here was lifted where this screen could not hear it (its picture was replaced).
      if (finger !== null) clearTimeout(finger.hold);
      fingerRef.current = {
        start: event,
        page: pageRef.current.shown(),
        state: 'waiting',
        at: event.clientY,
        hold: setTimeout(press, HOLD_MS),
      };
      return true;
    },
    move: event => {
      const finger = fingerRef.current;
      if (finger === null || finger.start.pointerId !== event.pointerId) return false;
      if (finger.state === 'over') return true;
      if (finger.state === 'waiting') {
        const across = Math.abs(event.clientX - finger.start.clientX);
        const down = Math.abs(event.clientY - finger.start.clientY);
        if (Math.max(across, down) < TAP_PX) return true;
        if (across >= down) return !press();
        clearTimeout(finger.hold);
      }
      if (event.clientY !== finger.at) pageRef.current.scroll(finger.start, finger.at - event.clientY);
      fingerRef.current = { ...finger, state: 'scrolling', at: event.clientY };
      return true;
    },
    up: event => {
      const finger = fingerRef.current;
      if (finger === null || finger.start.pointerId !== event.pointerId) return false;
      if (event.type !== 'pointercancel' && press()) return false;
      clearTimeout(finger.hold);
      fingerRef.current = null;
      return true;
    },
  };
}
