/**
 * A REAL WHEEL TO THE END OF A PAGE, and what is left of the page after it.
 *
 * Two faults hide where a page fits the window or the test only looks at the document: a page whose scroller never moves (it has
 * no height of its own, or an overscroll rule keeps the wheel from the scroller around it), and a page whose scroller is longer than
 * its content (a box taken out of the flow hangs on the scroller and makes it taller), so the end of the page is an empty screen.
 * Neither shows in `scrollWidth`, and neither shows with a script that sets `scrollTop`: only a real wheel over the content does.
 */
import type { Page } from 'playwright-core';

export interface WheelEnd {
  /** How far the wheel moved the page, in pixels, summed over every scroller. 0 is a page that does not scroll. */
  readonly moved: number;
  /** The window's height, and how far above its bottom the last thing a person can see ends (after the wheel went to the end). */
  readonly windowHeight: number;
  readonly lastBottom: number;
  /** The words of that last visible thing, to say which one it was. */
  readonly last: string;
}

/** Every scroller's position added up: a wheel that moves any one of them changes it. */
const position = async (tab: Page): Promise<number> =>
  await tab.evaluate(() => {
    let sum = document.scrollingElement?.scrollTop ?? 0;
    for (const node of document.querySelectorAll('*')) sum += node.scrollTop;
    return sum;
  });

/**
 * Wheel over the middle of the window (over the content, not the header) until nothing moves, then find the last thing that is
 * really painted on screen: a leaf element whose centre is inside the window and is what `elementFromPoint` finds there, so
 * a box clipped by its scroller or hidden under another does not count.
 */
export const wheelToEnd = async (tab: Page): Promise<WheelEnd> => {
  // Every scroller that has something to give, the one with most first, each with a spot that belongs to IT and not to a scroller
  // inside it (a header above the list is the outer scroller's own: a wheel there is what leads a person into a page that is too
  // long). The window's middle when nothing scrolls at all.
  const spots = await tab.evaluate(() => {
    const scrolls = (node: Element): boolean => /auto|scroll/.test(getComputedStyle(node).overflowY);
    const nearest = (node: Element | null): Element | null => {
      for (let at = node; at !== null; at = at.parentElement) if (scrolls(at)) return at;
      return null;
    };
    const found: { x: number; y: number; room: number }[] = [];
    for (const node of document.querySelectorAll('*')) {
      const room = node.scrollHeight - node.clientHeight;
      if (room <= 4 || !scrolls(node)) continue;
      const box = node.getBoundingClientRect();
      const top = Math.max(0, box.top);
      const bottom = Math.min(innerHeight, box.bottom);
      const left = Math.max(0, box.left);
      const right = Math.min(innerWidth, box.right);
      if (bottom - top < 20 || right - left < 40) continue;
      let spot = { x: (left + right) / 2, y: (top + bottom) / 2 };
      search: for (let row = 0; row < 12; row += 1)
        for (const share of [0.5, 0.25, 0.75]) {
          const x = left + (right - left) * share;
          const y = top + ((bottom - top) * (row + 0.5)) / 12;
          if (nearest(document.elementFromPoint(x, y)) === node) {
            spot = { x, y };
            break search;
          }
        }
      found.push({ ...spot, room });
    }
    return found.sort((first, second) => second.room - first.room);
  });
  const places =
    spots.length > 0
      ? spots
      : [{ x: (tab.viewportSize()?.width ?? 390) / 2, y: (tab.viewportSize()?.height ?? 420) / 2 }];
  let at = await position(tab);
  /** Wheel one way over one spot until nothing moves; the distance it went. */
  const run = async (spot: { x: number; y: number }, step: number): Promise<number> => {
    await tab.mouse.move(spot.x, spot.y);
    let still = 0;
    const from = at;
    for (let turn = 0; turn < 80 && still < 2; turn += 1) {
      await tab.mouse.wheel(0, step);
      await tab.waitForTimeout(90);
      const now = await position(tab);
      still = now === at ? still + 1 : 0;
      at = now;
    }
    return Math.abs(at - from);
  };
  // Down to the end, over each scroller in turn. A conversation starts at its end (the newest message), so it has nothing to give
  // downwards: it goes up instead.
  let travelled = 0;
  for (const spot of places) travelled += await run(spot, 600);
  if (travelled === 0) for (const spot of places) travelled += await run(spot, -600);
  const end = await tab.evaluate(() => {
    let lastBottom = 0;
    let last = '';
    for (const node of document.body.querySelectorAll('*')) {
      if (node.closest('.sr-only, [aria-hidden="true"], script, style')) continue;
      if (node.children.length > 0 && !(node instanceof SVGElement)) continue;
      const box = node.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
      const top = document.elementFromPoint(x, y);
      if (top === null || !(top === node || node.contains(top) || top.contains(node))) continue;
      if (box.bottom > lastBottom) {
        lastBottom = box.bottom;
        last = (node.textContent ?? node.getAttribute('aria-label') ?? node.tagName).trim().slice(0, 40);
      }
    }
    return { windowHeight: innerHeight, lastBottom: Math.round(lastBottom), last };
  });
  return { moved: Math.round(travelled), ...end };
};

/** The sentence a failed case prints, or null when the page scrolled and ended on its content. */
export const wheelProblem = (end: WheelEnd, name: string): string | null => {
  if (end.moved <= 0)
    return `${name}: a wheel over the page moved nothing. Either it fits the window (give the scene more rows) or it cannot be scrolled.`;
  const empty = end.windowHeight - end.lastBottom;
  if (empty > 160)
    return `${name}: at the end of the wheel the last thing a person can see ends ${empty} px above the window's bottom (${end.last}): the page's end is an empty screen.`;
  return null;
};
