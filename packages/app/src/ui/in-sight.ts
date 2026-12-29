/** Pixels: a scroll position is a broken number on some screens, so "at the end" is the last few. */
export const END_NEAR = 4;

const CUTS = /auto|scroll|hidden|clip/u;

/** Whether the element is on the screen now: inside the window and inside every box around it that cuts off what is over its edge. */
export const isInSight = (element: Element): boolean => {
  const { top, bottom } = element.getBoundingClientRect();
  const isWithin = (from: number, to: number): boolean => top >= from - END_NEAR && bottom <= to + END_NEAR;
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (around === document.body || around === document.documentElement) continue;
    if (!CUTS.test(getComputedStyle(around).overflowY)) continue;
    const edge = around.getBoundingClientRect();
    if (!isWithin(edge.top, edge.bottom)) return false;
  }
  return isWithin(0, window.innerHeight);
};
