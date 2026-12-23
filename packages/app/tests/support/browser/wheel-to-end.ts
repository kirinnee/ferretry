/**
 * A REAL WHEEL TO THE END OF A PAGE, and what is left of the page after it.
 *
 * Two faults hide where a page fits the window or the test only looks at the document: a page whose scroller never moves (it has
 * no height of its own, or an overscroll rule keeps the wheel from the scroller around it), and a page whose scroller is longer than
 * its content (a box taken out of the flow hangs on the scroller and makes it taller), so the end of the page is an empty screen.
 * Neither shows in `scrollWidth`, and neither shows with a script that sets `scrollTop`: only a real wheel over the content does.
 */
import type { Page } from 'playwright-core';
import { firstStuckShare, probeWheel, waitForMove } from '../wheel-probe.ts';

export interface WheelEnd {
  /** How far the wheel moved the page, in pixels, summed over every scroller. 0 is a page that does not scroll. */
  readonly moved: number;
  /** The window's height, and how far above its bottom the last thing a person can see ends (after the wheel went to the end). */
  readonly windowHeight: number;
  readonly lastBottom: number;
  /** The words of that last visible thing, to say which one it was. */
  readonly last: string;
  /** A point where a scroller with room lies under the pointer and a wheel still moves nothing: the page is stuck there. */
  readonly stuck: string | null;
  /** The longest a wheel took to move the page (0 when none was timed): a page that answers late says so here, and is not called stuck. */
  readonly slowestMs: number;
}

/** How long a wheel may take to move a page before it is called stuck (a real page answers in a few frames; a loaded machine in a few seconds). */
const PATIENCE_MS = 3_000;
/** How long the first wheel of a run may take to move the page before the run says it moved nothing. */
const FIRST_TURN_MS = 1_000;
/** How long the page may stay still before it is taken to have stopped moving. */
const SETTLE_MS = 600;
/** A wheel that took longer than this to move the page is printed, so the next red explains itself. */
const SLOW_MS = 400;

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
export const wheelToEnd = async (tab: Page, options: { readonly patienceMs?: number } = {}): Promise<WheelEnd> => {
  const patience = options.patienceMs ?? PATIENCE_MS;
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
  const pageIo = {
    position: async () => await position(tab),
    pause: async (ms: number) => await tab.waitForTimeout(ms),
  };
  // Until a wheel has moved this page the first turn waits a second for it to answer at all; once one has, the wait is twice the longest answer seen
  // (a page at its end, like a conversation, has nothing to give downwards and must not make every run pay a second).
  const firstTurnMs = (): number => (slowest > 0 ? Math.min(FIRST_TURN_MS, Math.max(90, slowest * 2)) : FIRST_TURN_MS);
  /** Wheel one way over one spot until nothing moves; the distance it went. */
  const run = async (spot: { x: number; y: number }, step: number): Promise<number> => {
    await tab.mouse.move(spot.x, spot.y);
    let still = 0;
    const from = at;
    for (let turn = 0; turn < 80 && still < 2; turn += 1) {
      const sent = performance.now();
      await tab.mouse.wheel(0, step);
      // The first turn of a run waits for the page to answer at all (a slow page is not a page that does not scroll). Once a wheel has been timed every
      // turn waits as long as that page needs (twice its slowest answer): a late page must be wheeled to its END before the end is judged.
      const now = await waitForMove(pageIo, at, turn === 0 || slowest > 0 ? firstTurnMs() : 90);
      if (turn === 0 && now !== at) slowest = Math.max(slowest, Math.round(performance.now() - sent));
      still = now === at ? still + 1 : 0;
      at = now;
    }
    return Math.abs(at - from);
  };
  // Down to the end, over each scroller in turn. A conversation starts at its end (the newest message), so it has nothing to give
  // downwards: it goes up instead.
  // First, down the middle of the window: wherever some scroller under the pointer has room, a wheel there must move something. (Over the tabs above a stuck list the page moves; over the list it does not.)
  let stuck: string | null = null;
  await tab.evaluate(() => {
    (window as unknown as { __tops: [Element, number][] }).__tops = [...document.querySelectorAll('*')].map(node => [
      node,
      node.scrollTop,
    ]);
  });
  let travelled = 0;
  let slowest = 0;
  const size = tab.viewportSize() ?? { width: 390, height: 420 };
  let movedAgain = false;
  const stuckShare = await firstStuckShare([0.15, 0.3, 0.5, 0.7, 0.85], async share => {
    const point = { x: size.width / 2, y: size.height * share };
    const under = await tab.evaluate(({ x, y }) => {
      for (let node = document.elementFromPoint(x, y); node !== null; node = node.parentElement)
        if (node.scrollHeight - node.clientHeight > 4 && /auto|scroll/.test(getComputedStyle(node).overflowY))
          return true;
      return false;
    }, point);
    if (!under) return false;
    const from = at;
    await tab.mouse.move(point.x, point.y);
    const probe = await probeWheel(
      {
        wheel: async step => await tab.mouse.wheel(0, step),
        position: async () => await position(tab),
        pause: async ms => await tab.waitForTimeout(ms),
        now: () => performance.now(),
        putBack: async () => {
          await tab.evaluate(() => {
            for (const [node, top] of (window as unknown as { __tops: [Element, number][] }).__tops)
              node.scrollTop = top;
          });
          return await position(tab);
        },
      },
      from,
      patience,
    );
    if (probe.tookMs !== null) slowest = Math.max(slowest, probe.tookMs);
    movedAgain = probe.movedAgain === true;
    // Back to where every scroller stood: the next point, and the wheel to the end below, start from the page as it opened.
    await tab.evaluate(() => {
      for (const [node, top] of (window as unknown as { __tops: [Element, number][] }).__tops) node.scrollTop = top;
    });
    at = await position(tab);
    return probe.tookMs === null;
  });
  if (stuckShare !== null)
    stuck =
      Math.round(stuckShare * 100) +
      (movedAgain
        ? ' % down the window moved the page again without a wheel'
        : ' % down the window (waited ' + patience + ' ms)');
  for (const spot of places) travelled += await run(spot, 600);
  if (travelled === 0) for (const spot of places) travelled += await run(spot, -600);
  // A page that answers late is still moving when the wheel stops: let what it was sent land before the end of the page is judged.
  // Only a page that was seen answering late pays for it: a page that answered at once has nothing left to land.
  for (let settle = 0; settle < 10 && slowest > SLOW_MS; settle += 1) {
    const landed = await waitForMove(pageIo, at, SETTLE_MS);
    if (landed === at) break;
    travelled += Math.abs(landed - at);
    at = landed;
  }
  const end = await tab.evaluate(() => {
    let lastBottom = 0;
    let last = '';
    for (const node of document.body.querySelectorAll('*')) {
      if (node.closest('.sr-only, [aria-hidden="true"], script, style')) continue;
      // Not what a closed fold holds; and a row's own words count when an icon stands beside them.
      if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const words = [...node.childNodes].find(
        child => child.nodeType === Node.TEXT_NODE && (child.textContent ?? '').trim() !== '',
      );
      if (words === undefined && node.children.length > 0) continue;
      const range = document.createRange();
      if (words !== undefined) range.selectNodeContents(words);
      const box = words === undefined ? node.getBoundingClientRect() : range.getBoundingClientRect();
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
  if (slowest > SLOW_MS) console.log('wheel-to-end: the slowest wheel took ' + slowest + ' ms to move the page');
  return { moved: Math.round(travelled), stuck, slowestMs: slowest, ...end };
};

/** The sentence a failed case prints, or null when the page scrolled and ended on its content. */
export const wheelProblem = (end: WheelEnd, name: string): string | null => {
  if (end.stuck?.endsWith('without a wheel'))
    return `${name}: a wheel ${end.stuck}: either the page swallows the wheel, or it loads something late (older rows, a picture that grows).`;
  if (end.stuck !== null)
    return (
      name +
      ': a wheel ' +
      end.stuck +
      ' moves nothing, though the page under it is longer than the window: it cannot be scrolled there.'
    );
  if (end.moved <= 0)
    return `${name}: a wheel over the page moved nothing. Either it fits the window (give the scene more rows) or it cannot be scrolled.`;
  const empty = end.windowHeight - end.lastBottom;
  if (empty > 160)
    return `${name}: at the end of the wheel the last thing a person can see ends ${empty} px above the window's bottom (${end.last}): the page's end is an empty screen.`;
  return null;
};
