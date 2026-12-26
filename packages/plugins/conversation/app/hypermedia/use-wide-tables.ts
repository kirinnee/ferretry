/**
 * A TABLE WIDER THAN ITS ROOM SAYS THAT IT SLIDES (the owner's agenda on a phone, 2026-12-25). Durian draws the box a table scrolls in, so
 * no component of ours holds it: after each drawing this finds the boxes of the message and marks the edge with more beyond it
 * (`data-fy-more`), kept in step with the scroll and the size. `dh-theme.css` fades that edge. A table that fits carries no mark.
 */
import { type RefObject, useEffect } from 'react';

const mark = (box: HTMLElement): void => {
  const before = box.scrollLeft > 1;
  const after = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
  if (before || after) box.dataset.fyMore = before && after ? 'both' : before ? 'start' : 'end';
  else delete box.dataset.fyMore;
};

/** `drawn`: what is on screen now; a new drawing is looked through again. */
export const useWideTables = (message: RefObject<HTMLElement | null>, drawn: unknown): void => {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the tables on screen change with the drawing
  useEffect(() => {
    const boxes = [...(message.current?.querySelectorAll<HTMLElement>('.table-wrap') ?? [])];
    if (boxes.length === 0) return undefined;
    const measure = (): void => boxes.forEach(mark);
    measure();
    for (const box of boxes) box.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    for (const box of boxes) {
      observer?.observe(box);
      if (box.firstElementChild !== null) observer?.observe(box.firstElementChild);
    }
    return () => {
      for (const box of boxes) box.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [message, drawn]);
};
