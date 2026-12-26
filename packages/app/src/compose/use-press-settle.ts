/**
 * THE SETTLING TIME OF A STEP PAGE'S MAIN BUTTON. Every page of a stepper keeps its main button at the same place, so a second tap meant for
 * the page that was just left lands on the new page's main button ("Continue" then "Connect" on the pairing pages, and the warning between them
 * is never read). A POINTER press (`click.detail > 0`) on the main button therefore counts only if the page had been on screen for
 * `PRESS_SETTLE_MS` WHEN THE FINGER PRESSED: the page's paint time (`seenAt`, taken in the second animation frame after its own content is
 * there; null until then, and null again whenever the page, the loading cover or the busy state changes) against the press's own
 * `event.timeStamp`, not against when the handler happened to run (a blocked thread runs a handler late). Nothing is drawn disabled: an early
 * press is simply not taken.
 *
 * There is NO ceiling: a page that was never painted counts no pointer press, and one that is painted counts them 500 ms later.
 * Never dead: a keyboard or screen-reader activation has `detail` 0 and is never held; a press 500 ms after the paint always counts; a
 * `timeStamp` that is 0, not finite, later than now or from another clock (epoch-sized) is replaced by `performance.now()`; and once the page has been
 * on screen `PRESS_CLOCK_TRUST_MS` (5 s) every press counts, whatever clock it carries.
 * A held or repeated Enter: when the page changes while the focus is inside the frame, the focus moves to the page's heading, so a second
 * Enter lands on nothing (a keyboard press is not delayed, so the focus is what protects it).
 */
import { type MouseEvent, type RefObject, useCallback, useEffect, useRef } from 'react';

/** How long a new page must have been on screen before a pointer press on its main button counts. */
const PRESS_SETTLE_MS = 500;
/** Once a page has been on screen this long every press counts, whatever clock its event carries: the button is never dead. */
const PRESS_CLOCK_TRUST_MS = 5000;
/** A `timeStamp` above this is not on the `performance.now()` clock (an epoch time in ms is about 1.7e12). */
const MAX_CLOCK_MS = 1e11;

interface PressSettle {
  /** Wrap the main button's `onClick`: a pointer press inside the settling time is swallowed. */
  readonly guard: (onClick: (() => void) | undefined) => ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
}

/** When the press happened, on the `performance.now()` clock: the event's own time stamp, or now when that cannot be trusted. */
const pressTimeOf = (stamp: number): number => {
  const now = performance.now();
  return Number.isFinite(stamp) && stamp > 0 && stamp <= now && stamp < MAX_CLOCK_MS ? stamp : now;
};

/** Whether a pointer press counts: the page was painted (`painted`) and the finger came down 500 ms after that. One rule for the frame's main button and for a button on a page. */
export function pointerPressCounts(painted: number | null, event: MouseEvent<HTMLElement>): boolean {
  if (event.detail <= 0) return true;
  return !(
    painted === null ||
    (performance.now() - painted <= PRESS_CLOCK_TRUST_MS &&
      pressTimeOf(event.nativeEvent.timeStamp) - painted < PRESS_SETTLE_MS)
  );
}

/**
 * THE SAME SETTLING TIME FOR A BUTTON ON A PAGE (not the frame's main button): "Add 1 server" turns into "Test 1 server" in the same place,
 * and a second tap meant for the first would start the test unread. `stage` names what the button says now: a new value starts the time again.
 * A keyboard activation (`detail` 0) is never held.
 */
export function useButtonSettle(stage: string): (onClick: () => void) => (event: MouseEvent<HTMLElement>) => void {
  const seenAt = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stage` is the trigger that starts the time again; the effect does not read it.
  useEffect(() => {
    seenAt.current = null;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        seenAt.current = performance.now();
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [stage]);
  return useCallback(
    (onClick: () => void) =>
      (event: MouseEvent<HTMLElement>): void => {
        if (!pointerPressCounts(seenAt.current, event)) {
          event.preventDefault();
          return;
        }
        onClick();
      },
    [],
  );
}

/**
 * @param page which page this is: a new value starts the time again, the same value (a page drawn again) does not.
 * @param covered the page's own content is not on screen yet (a loading cover is up) or the page is working (`next.busy`): the time has not started; it starts again when this turns false, so a button that turns into another act in place (Add 1 server, then Test 1 server) settles again, and a work that ends in an error leaves a button that counts again after the same time.
 * @param enabled `false`: the page opted out (its main button starts nothing), so a press is never held.
 * @param frame the frame's element, and `heading` its title: where the focus goes when the page changes under it.
 */
export function usePressSettle(
  page: string | undefined,
  covered: boolean,
  enabled: boolean,
  frame: RefObject<HTMLElement | null>,
  heading: RefObject<HTMLElement | null>,
): PressSettle {
  /** When this page was painted (`performance.now()`), null until it is. */
  const seenAt = useRef<number | null>(null);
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
    seenAt.current = null;
    root?.toggleAttribute('data-settled', !enabled);
    if (covered || !enabled) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        const painted = performance.now();
        seenAt.current = painted;
        settle = setTimeout(() => root?.toggleAttribute('data-settled', true), PRESS_SETTLE_MS);
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      if (settle !== undefined) clearTimeout(settle);
    };
  }, [page, covered, enabled, frame]);
  const guard = useCallback(
    (onClick: (() => void) | undefined) =>
      onClick === undefined
        ? undefined
        : (event: MouseEvent<HTMLButtonElement>): void => {
            if (enabled && !pointerPressCounts(seenAt.current, event)) {
              event.preventDefault();
              return;
            }
            onClick();
          },
    [enabled],
  );
  return { guard };
}
