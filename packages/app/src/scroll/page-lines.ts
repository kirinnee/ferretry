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
 * The elements with a text that begin inside the box; where one long text fills it, the next one under it. What begins above the box is looked
 * into, never taken. THE OUTERMOST ARE KEPT, in reading order: a chart across the top edge has dozens of pieces in view, and not one of them is
 * there before it is drawn again, while the paragraph beside it is.
 */
export function linesInView(region: Element, box: Element): PageScroll {
  const { top, bottom } = box.getBoundingClientRect();
  const begins: { readonly element: Element; readonly at: number; readonly depth: number }[] = [];
  const look = (within: Element, depth: number): void => {
    for (const child of within.children) {
      if (child instanceof SVGElement) continue;
      const rect = child.getBoundingClientRect();
      // No box of its own (`display: contents`): its children are laid out as if they stood here.
      if (rect.height === 0 && rect.width === 0) {
        if (getComputedStyle(child).display === 'contents') look(child, depth);
        continue;
      }
      if (rect.bottom <= top || floats(child)) continue;
      if (rect.top >= bottom && begins.length > 0) return;
      if (rect.top < top) look(child, depth + 1);
      else if (sizeOf(child) > 0) begins.push({ element: child, at: rect.top - top, depth });
    }
  };
  look(region, 0);
  const outermost = begins.toSorted((one, other) => one.depth - other.depth).slice(0, LINES);
  return Object.fromEntries(
    outermost.map(({ element, at }) => [`${LINE}${elementPath(region, element)}:${sizeOf(element)}`, at]),
  );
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
