/**
 * THE LINES A READER HAD BEFORE THEM, for a page whose height is not the same when it is opened again: a chart above is drawn only as it
 * comes near, so the offset alone lands beside the text that was read (200 to 700 px, measured on a long design).
 *
 * A line is an element of the page, by its path from the page root, with the LENGTH of its text and how far under the top edge it began. The
 * length says whether the same element stands there again; no word of the text is kept. Several lines are kept, so one that has changed
 * costs nothing: the chat's own way (`rows-in-view.ts` of the conversation plugin), for a page, whose parts have no names. They are filed beside the offsets of the page, each under one key: `line:<path>:<length>`.
 */
import { elementAtPath, elementPath, LINE, type PageScroll } from './scroll-memory.ts';

/** How many lines are kept: the first of them that is found again is enough. */
const LINES = 4;

/** Stays at its place while the page moves under it: it says nothing about where the page stands. */
const floats = (element: Element): boolean => /^(?:sticky|fixed|absolute)$/u.test(getComputedStyle(element).position);

const sizeOf = (element: Element): number => element.textContent?.length ?? 0;

/**
 * The first elements with a text that begin inside the box, in reading order; where one long text fills it, the next one under it. What begins
 * above the box is looked into, never taken.
 */
export function linesInView(region: Element, box: Element): PageScroll {
  const { top, bottom } = box.getBoundingClientRect();
  const found: Record<string, number> = {};
  let count = 0;
  const look = (within: Element): void => {
    for (const child of within.children) {
      if (count === LINES) return;
      const rect = child.getBoundingClientRect();
      // No box of its own (`display: contents`): its children are laid out as if they stood here.
      if (rect.height === 0 && rect.width === 0) {
        if (getComputedStyle(child).display === 'contents') look(child);
        continue;
      }
      if (rect.bottom <= top || floats(child)) continue;
      if (rect.top >= bottom && count > 0) return;
      if (rect.top < top) {
        look(child);
        continue;
      }
      const path = elementPath(region, child);
      const size = sizeOf(child);
      if (path === null || size === 0) continue;
      found[`${LINE}${path}:${size}`] = rect.top - top;
      count += 1;
    }
  };
  look(region);
  return found;
}

/** How far the box must move so that the first line that is there again stands where it stood; `undefined` while none is. */
export function offTheLine(region: Element, box: Element, saved: PageScroll): number | undefined {
  for (const [key, at] of Object.entries(saved)) {
    const [, path, size] = /^line:([\d.]+):(\d+)$/u.exec(key) ?? [];
    if (path === undefined) continue;
    const element = elementAtPath(region, path);
    if (element === null || element.getClientRects().length === 0 || sizeOf(element) !== Number(size)) continue;
    return element.getBoundingClientRect().top - box.getBoundingClientRect().top - at;
  }
  return undefined;
}
