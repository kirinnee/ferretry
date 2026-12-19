import { useLayoutEffect, useState } from 'react';

/** Below this page width the settings list stands above the panel as a picker, not beside it: list 220 + gap 24 + a panel of at least 356. */
const LIST_BESIDE_MIN = 600;

/**
 * Whether the settings list must give up its column, decided by the room THIS PAGE has (after the drawer, a rail or any panel
 * beside it took theirs), never by the window's width or by what kind of device it is: an unfolded Fold (884px) or a tablet has
 * the room and gets the list beside the panel. Read before paint, then kept live as the page resizes.
 */
export function useListStacked(page: { readonly current: HTMLElement | null }): boolean {
  const [stacked, setStacked] = useState(false);
  useLayoutEffect(() => {
    const element = page.current;
    if (element === null) return;
    const measure = (): void => setStacked(element.clientWidth - paddingOf(element) < LIST_BESIDE_MIN);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [page]);
  return stacked;
}

/** The element's left and right padding, which `clientWidth` counts and the list's room does not. */
function paddingOf(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
}
