/**
 * ROOM UNDER THE CONNECTION LINES. The lines hang over the top of the page and move nothing (`.fy-status-float`), so they lie on the first thing under
 * the head of an open item or of the Inbox: a button there could not be pressed. Above that first thing the page gets as much room as the lines cover,
 * and is scrolled by the same amount in the same frame: nothing moves, and a pull down brings out what lay under the lines.
 *
 * - A page that is opened while the lines are there begins under them.
 * - The room goes with the lines. A reader who has pulled it out keeps it until they scroll past it, so nothing jumps then either. A page too short
 *   to be scrolled past it gives it back at once and moves up by it: else an empty strip would stay there for good. Never under a finger or a mouse
 *   button that is down: then a moment after it is let go.
 * - A head that is none any more (full screen was left) gives its room back at once. One that is gone takes the way at the end of its box with it: the
 *   box may stay and hold the next page.
 * - A page too short to scroll gets the way it lacks at its end. That makes it as high as it may be, so a pull works in the empty space under its
 *   words too; what stands at the foot is there by its own margin and does not move. A page that grows gives it back.
 */

/** The heads that stay on top while the page under them scrolls. */
const HEADS = '.fy-ask-head, .fy-inbox-head, .fy-item[data-reading-full] .fy-item__full-bar';

/** From the release to the move: a phone sends the press itself a moment after the finger has gone, and it must meet what was under the finger. */
const AFTER_RELEASE_MS = 350;
const PRESSES = ['mousedown', 'mouseup', 'dragend', 'touchstart', 'touchend', 'touchcancel'] as const;

interface Room {
  readonly box: HTMLElement;
  /** The room there is above the page's first thing, in px. */
  readonly px: number;
}

const scrollerOf = (head: HTMLElement): HTMLElement | undefined => {
  for (let box = head.parentElement; box !== null; box = box.parentElement)
    if (/auto|scroll/u.test(getComputedStyle(box).overflowY)) return box;
  return undefined;
};

/** The element itself where it is drawn, else the first drawn one in it (a box with `display: contents` is none of its own). */
const drawnIn = (element: Element): Element | undefined => {
  if (element.getBoundingClientRect().height > 0) return element;
  for (const child of element.children) {
    const drawn = drawnIn(child);
    if (drawn !== undefined) return drawn;
  }
  return undefined;
};
/** The first thing of the page that is drawn after the head, beside it or beside a box it stands in: what the lines lie on. */
const firstUnder = (head: HTMLElement, box: HTMLElement): Element | undefined => {
  for (let at: Element | null = head; at !== null && at !== box; at = at.parentElement)
    for (let next = at.nextElementSibling; next !== null; next = next.nextElementSibling) {
      const drawn = drawnIn(next);
      if (drawn !== undefined) return drawn;
    }
  return undefined;
};

/** Takes back what is more at the page's end than its way to the room above needs: the page has grown, or is another one. */
const trim = ({ box, px }: Room): void => {
  const given = Number.parseFloat(box.style.paddingBlockEnd);
  const spare = box.scrollHeight - box.clientHeight - Math.max(box.scrollTop, px);
  if (!(given > 0 && spare > 0)) return;
  // Without that way the box is shorter for a moment and takes the reader to its top.
  const at = box.scrollTop;
  box.style.paddingBlockEnd = '';
  const own = Number.parseFloat(getComputedStyle(box).paddingBottom);
  if (given - spare > own) box.style.paddingBlockEnd = `${String(given - spare)}px`;
  box.scrollTop = at;
};

/** Whether the page by itself, without the way given at its end, is too short to be scrolled on by this much. */
const cannotPass = (box: HTMLElement, px: number): boolean => {
  const at = box.scrollTop;
  const given = box.style.paddingBlockEnd;
  box.style.paddingBlockEnd = '';
  const own = box.scrollHeight - box.clientHeight;
  box.style.paddingBlockEnd = given;
  box.scrollTop = at;
  return own < px;
};

const give = (head: HTMLElement, px: number): void => {
  head.style.marginBlockEnd = px === 0 ? '' : `${String(px)}px`;
};

/** Gives the page under each head its room, as the lines come, change and go. Answers how to stop. */
export function roomUnderLines(lines: HTMLElement, page: HTMLElement): () => void {
  const rooms = new Map<HTMLElement, Room>();
  /** A finger or a mouse button is down, or was a moment ago. */
  let pressed = false;
  let released: ReturnType<typeof setTimeout> | undefined;

  /** Changes the room above what follows the head, and holds that where it stands. */
  const change = (head: HTMLElement, box: HTMLElement, px: number): void => {
    const first = firstUnder(head, box);
    const stood = first?.getBoundingClientRect().top;
    box.style.paddingBlockEnd = '';
    give(head, px);
    rooms.set(head, { box, px });
    if (first === undefined || stood === undefined) return;
    const moved = (): number => first.getBoundingClientRect().top - stood;
    box.scrollTop += moved();
    const short = moved();
    if (short < 1) return;
    // Too short to scroll that far: as much more at its end as makes the way exactly long enough.
    const more = Number.parseFloat(getComputedStyle(box).paddingBottom) + box.clientHeight + short;
    box.style.paddingBlockEnd = `${String(more)}px`;
    box.scrollTop += short;
    box.style.paddingBlockEnd = `${String(more - (box.scrollHeight - box.clientHeight - box.scrollTop))}px`;
  };

  const fit = (opened: boolean, scrolling = false): void => {
    const low = lines.offsetHeight === 0 ? undefined : lines.getBoundingClientRect().bottom;
    const heads = new Set([...page.querySelectorAll<HTMLElement>(HEADS)].filter(head => head.offsetHeight > 0));
    for (const [head, room] of rooms) {
      if (heads.has(head)) continue;
      // No head any more (full screen was left): its room goes, and what was read stays where it stands. Gone or hidden: there is nothing to hold.
      if (head.offsetHeight > 0) change(head, room.box, 0);
      else {
        give(head, 0);
        room.box.style.paddingBlockEnd = '';
      }
      rooms.delete(head);
    }
    for (const head of heads) {
      const box = scrollerOf(head);
      if (box === undefined) continue;
      const room = rooms.get(head);
      const px = low === undefined ? 0 : Math.max(0, Math.ceil(low - head.getBoundingClientRect().bottom));
      if (room === undefined && opened) {
        give(head, px);
        rooms.set(head, { box, px });
      } else if (
        px > (room?.px ?? 0) ||
        // While the reader scrolls nothing is measured: that would stop the page on its way.
        (room !== undefined &&
          px < room.px &&
          (box.scrollTop >= room.px - px || (!scrolling && !pressed && cannotPass(box, room.px - px))))
      )
        change(head, box, px);
      else if (room === undefined) rooms.set(head, { box, px });
    }
    if (opened) for (const room of rooms.values()) trim(room);
  };

  const added = new MutationObserver(() => look(true));
  const scrolled = (): void => look(false, true);
  const unwatch = (): void => {
    added.disconnect();
    page.removeEventListener('scroll', scrolled, true);
  };
  /** Looks, and goes on watching the page for as long as there are lines or a room is left. */
  const look = (opened: boolean, scrolling = false): void => {
    fit(opened, scrolling);
    unwatch();
    const hanging = lines.offsetHeight > 0;
    if (!hanging && ![...rooms.values()].some(room => room.px > 0)) return;
    added.observe(page, { attributeFilter: ['data-reading-full'], childList: true, subtree: true });
    if (!hanging) page.addEventListener('scroll', scrolled, { capture: true, passive: true });
  };
  const press = (event: Event): void => {
    clearTimeout(released);
    const down = event.type === 'mousedown' || ('touches' in event && (event as TouchEvent).touches.length > 0);
    if (down) pressed = true;
    else
      released = setTimeout(() => {
        pressed = false;
        look(false);
      }, AFTER_RELEASE_MS);
  };
  for (const kind of PRESSES) document.addEventListener(kind, press, { capture: true, passive: true });
  const sized = new ResizeObserver(() => look(false));
  sized.observe(lines);
  return () => {
    sized.disconnect();
    unwatch();
    clearTimeout(released);
    for (const kind of PRESSES) document.removeEventListener(kind, press, true);
  };
}
