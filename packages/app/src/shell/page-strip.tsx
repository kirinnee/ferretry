/**
 * WHAT RUNS ON A COVERED PAGE STAYS IN SIGHT (the owner's side, 2026-12-26: "the microphone never runs unseen"). An overlay stands over a page
 * that stays mounted under it, inert: nothing on it can be seen or pressed. A dictation that was begun there goes on, so its strip is drawn
 * HERE instead, over the overlay, with its own Stop. The overlay offers a place at its foot; what it draws may offer a better one
 * (an agenda item: right above its answers), and the place that was offered last is the one used.
 */
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

const places: HTMLElement[] = [];
const listeners = new Set<() => void>();
const tell = (): void => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const last = (): HTMLElement | null => places.at(-1) ?? null;
const none = (): null => null;

/** A place for the strip: no height of its own, so nothing moves; the strip stands on it, over what is above. */
export function PageStripPlace() {
  const place = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = place.current;
    if (element === null) return undefined;
    places.push(element);
    tell();
    return () => {
      places.splice(places.indexOf(element), 1);
      tell();
    };
  }, []);
  return <div className="fy-page-strip" data-page-strip="" ref={place} />;
}

/** Where a covered page draws its running strip, or null when no overlay offers a place. */
export const usePageStripPlace = (): HTMLElement | null => useSyncExternalStore(subscribe, last, none);
