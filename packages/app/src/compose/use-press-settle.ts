/**
 * THE SETTLING TIME OF A STEP PAGE'S MAIN BUTTON. Every page of a stepper keeps its main button at the same place, so a second tap meant for the page that was just left lands on the new page's main button ("Continue" then "Connect" on the pairing pages, and the warning between them is
 * never read). A POINTER press (`click.detail > 0`) on the main button therefore counts only once the page has been on screen for
 * `PRESS_SETTLE_MS`, counted from the first painted frame after the page's own content is there (not from the press, not from the mount, and
 * not while the loading cover is up). Nothing is drawn disabled: an early press is simply not taken.
 *
 * Never dead: a keyboard or screen-reader activation has `detail` 0 and is never held; a press after the time always counts; and a page whose
 * frame never paints (a hidden tab) opens by itself after `PRESS_SETTLE_CEILING_MS`.
 * A held or repeated Enter: when the page changes while the focus is on the page's footer, the focus moves to the page's heading, so a second
 * Enter lands on nothing (a keyboard press is not delayed, so the focus is what protects it).
 */
import { type MouseEvent, type RefObject, useCallback, useEffect, useRef } from 'react';

/** How long a new page must have been on screen before a pointer press on its main button counts. */
const PRESS_SETTLE_MS = 500;
/** The latest a page opens its main button to a pointer even when no frame was ever painted for it. */
const PRESS_SETTLE_CEILING_MS = 1500;

interface PressSettle {
  /** Wrap the main button's `onClick`: a pointer press inside the settling time is swallowed. */
  readonly guard: (onClick: (() => void) | undefined) => ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
}

/**
 * @param page which page this is: a new value starts the time again, the same value (a page drawn again) does not.
 * @param enabled `false`: the page opted out (its main button starts nothing), so a press is never held.
 * @param covered the page's own content is not on screen yet (a loading cover is up): the time has not started.
 * @param frame the frame's element, and `heading` its title: where the focus goes when the page changes under it.
 */
export function usePressSettle(
  page: string | undefined,
  covered: boolean,
  enabled: boolean,
  frame: RefObject<HTMLElement | null>,
  heading: RefObject<HTMLElement | null>,
): PressSettle {
  const open = useRef(false);
  const mounted = useRef(false);
  const current = useRef(page);
  useEffect(() => {
    // A page that changes under the focus (the same frame, a new page): the focus leaves the button, so a second Enter reaches nothing.
    if (mounted.current && current.current !== page) {
      const root = frame.current;
      const active = document.activeElement;
      if (root !== null && active !== null && root !== active && root.contains(active) && active !== heading.current) {
        heading.current?.focus({ preventScroll: true });
      }
    }
    mounted.current = true;
    current.current = page;
  }, [page, frame, heading]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `page` is the trigger that starts the time again; the effect does not read it.
  useEffect(() => {
    // `data-settled` on the frame says the main button now counts a pointer press (set on the element, no re-render): tests wait for it, a person never sees it.
    const root = frame.current;
    open.current = !enabled;
    root?.toggleAttribute('data-settled', !enabled);
    if (covered || !enabled) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        settle = setTimeout(() => {
          open.current = true;
          root?.toggleAttribute('data-settled', true);
        }, PRESS_SETTLE_MS);
      });
    });
    const ceiling = setTimeout(() => {
      open.current = true;
      root?.toggleAttribute('data-settled', true);
    }, PRESS_SETTLE_CEILING_MS);
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      if (settle !== undefined) clearTimeout(settle);
      clearTimeout(ceiling);
    };
  }, [page, covered, enabled, frame]);
  const guard = useCallback(
    (onClick: (() => void) | undefined) =>
      onClick === undefined
        ? undefined
        : (event: MouseEvent<HTMLButtonElement>): void => {
            if (enabled && event.detail > 0 && !open.current) {
              event.preventDefault();
              return;
            }
            onClick();
          },
    [enabled],
  );
  return { guard };
}
