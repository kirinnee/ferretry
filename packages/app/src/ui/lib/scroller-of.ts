/** The nearest ancestor that scrolls up and down: the area of the screen a view is read in. `null` when none does. */
export const scrollerOf = (from: Element | null | undefined): HTMLElement | null => {
  for (let up = from?.parentElement ?? null; up !== null; up = up.parentElement) {
    const { overflowY } = getComputedStyle(up);
    if (overflowY === 'auto' || overflowY === 'scroll') return up;
  }
  return null;
};
