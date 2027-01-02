/**
 * ROOM UNDER THE CONNECTION LINES. The lines hang over the top of the page and move nothing (`.fy-status-float`), so they lie on the first thing under
 * the head of an open item or of the Inbox: a button there could not be pressed. Above that first thing the page gets as much room as the lines cover,
 * and is scrolled by the same amount in the same frame: nothing moves, and a pull down brings out what lay under the lines.
 *
 * - A page that is opened while the lines are there begins under them.
 * - The room goes with the lines. A reader who has pulled it out keeps it until they scroll past it, so nothing jumps then either.
 * - A page too short to scroll gets the way it lacks at its end. That makes it as high as it may be, so a pull works in the empty space under its
 *   words too; what stands at the foot is there by its own margin and does not move.
 */

/** The heads that stay on top while the page under them scrolls. */
const HEADS = '.fy-ask-head, .fy-inbox-head, .fy-item[data-reading-full] .fy-item__full-bar';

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

/** The first thing that is drawn after the head: what the lines lie on. */
const firstUnder = (head: HTMLElement): Element | undefined => {
  for (let next = head.nextElementSibling; next !== null; next = next.nextElementSibling)
    if (next.getBoundingClientRect().height > 0) return next;
  return undefined;
};

const give = (head: HTMLElement, px: number): void => {
  head.style.marginBlockEnd = px === 0 ? '' : `${String(px)}px`;
};

/** Gives the page under each head its room, as the lines come, change and go. Answers how to stop. */
export function roomUnderLines(lines: HTMLElement, page: HTMLElement): () => void {
  const rooms = new Map<HTMLElement, Room>();

  /** Changes the room above what follows the head, and holds that where it stands. */
  const change = (head: HTMLElement, box: HTMLElement, px: number): void => {
    const first = firstUnder(head);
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

  const fit = (opened: boolean): void => {
    const low = lines.offsetHeight === 0 ? undefined : lines.getBoundingClientRect().bottom;
    for (const head of rooms.keys()) if (!head.isConnected) rooms.delete(head);
    for (const head of page.querySelectorAll<HTMLElement>(HEADS)) {
      if (head.offsetHeight === 0) continue;
      const box = scrollerOf(head);
      if (box === undefined) continue;
      const room = rooms.get(head);
      const px = low === undefined ? 0 : Math.max(0, Math.ceil(low - head.getBoundingClientRect().bottom));
      if (room === undefined && opened) {
        give(head, px);
        rooms.set(head, { box, px });
      } else if (px > (room?.px ?? 0) || (room !== undefined && px < room.px && box.scrollTop >= room.px - px))
        change(head, box, px);
      else if (room === undefined) rooms.set(head, { box, px });
    }
  };

  const added = new MutationObserver(() => fit(true));
  const scrolled = (): void => {
    if ([...rooms.values()].some(room => room.px > 0)) fit(false);
  };
  const sized = new ResizeObserver(() => {
    fit(false);
    added.disconnect();
    page.removeEventListener('scroll', scrolled, true);
    if (lines.offsetHeight > 0) added.observe(page, { childList: true, subtree: true });
    else page.addEventListener('scroll', scrolled, { capture: true, passive: true });
  });
  sized.observe(lines);
  return () => {
    sized.disconnect();
    added.disconnect();
    page.removeEventListener('scroll', scrolled, true);
  };
}
