/**
 * Keeps the paste field a person is in, and the button that finishes it, inside a card that scrolls in itself. A phone's
 * keyboard makes such a card short after the field took the focus, and the browser then no longer moves it.
 */
import { type RefObject, useEffect } from 'react';

const showForm = (box: HTMLElement): void => {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement) || !box.contains(field)) return;
  // The button first, the field last: with room for only one of them, the field wins.
  field.closest('form')?.querySelector('button[type="submit"]')?.scrollIntoView({ block: 'nearest' });
  field.scrollIntoView({ block: 'nearest' });
};

export function useKeepFieldInSight(box: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let frame = 0;
    const show = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (box.current !== null) showForm(box.current);
      });
    };
    const keyboard = globalThis.visualViewport;
    document.addEventListener('focusin', show);
    globalThis.addEventListener('resize', show);
    keyboard?.addEventListener('resize', show);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', show);
      globalThis.removeEventListener('resize', show);
      keyboard?.removeEventListener('resize', show);
    };
  }, [box]);
}
