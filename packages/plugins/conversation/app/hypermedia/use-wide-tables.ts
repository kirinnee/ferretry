/**
 * A TABLE WIDER THAN ITS ROOM SAYS THAT IT SLIDES (the owner's agenda on a phone, 2026-12-25). Durian draws the box a table scrolls in, so
 * no component of ours holds it: after each drawing this finds the boxes of the message and marks the edge with more beyond it
 * (`data-fy-more`), kept in step with the scroll and the size. `dh-theme.css` fades that edge. A table that fits carries no mark.
 *
 * ONE LOOK PER FRAME, NOT ONE PER MESSAGE: a long chat draws many messages with tables in one frame. When each message read its boxes and
 * wrote its marks inside its own effect, the next message's read made the browser style and lay out the page again (about 430 ms a
 * scroll through 20,000 rows). Now no effect measures anything: the whole app shares ONE `ResizeObserver`, which calls once after layout
 * with every new or resized box. That call FIRST reads every box, THEN writes the marks, and writes only a mark that changes. A scroll
 * settles its own box alone. The marks, and so the look, are exactly the same.
 */
import { type RefObject, useEffect } from 'react';

type More = 'start' | 'end' | 'both' | undefined;

/** The three numbers a mark is made of, read from one box: reading is the only thing this does. */
const look = (box: HTMLElement): More => {
  const before = box.scrollLeft > 1;
  const after = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
  return before && after ? 'both' : before ? 'start' : after ? 'end' : undefined;
};

/** Writes a mark that is not there yet; a box that already says it is not touched. */
const write = (box: HTMLElement, more: More): void => {
  if (box.getAttribute('data-fy-more') === (more ?? null)) return;
  if (more === undefined) box.removeAttribute('data-fy-more');
  else box.setAttribute('data-fy-more', more);
};

export interface WideTableMarks {
  /** Marks these boxes (and keeps them marked) until the returned function is called. */
  readonly watch: (boxes: readonly HTMLElement[]) => () => void;
}

/** The marker over one observer. `Observer` absent (no layout engine): the scroll alone still marks. */
export const createWideTableMarks = (Observer: typeof ResizeObserver | undefined): WideTableMarks => {
  /** The box a watched element belongs to: the box itself, or the table inside it (its size is the box's content). */
  const owner = new WeakMap<Element, HTMLElement>();
  const settle = (boxes: Iterable<HTMLElement>): void => {
    const seen = [...new Set(boxes)].filter(box => box.isConnected);
    // ALL the reads first, ALL the writes after: the browser lays the page out once for the whole pass.
    const marks = seen.map(box => look(box));
    for (const [at, box] of seen.entries()) write(box, marks[at]);
  };
  const observer =
    Observer === undefined
      ? undefined
      : new Observer(entries => {
          const boxes: HTMLElement[] = [];
          for (const entry of entries) {
            const box = owner.get(entry.target);
            if (box !== undefined) boxes.push(box);
          }
          settle(boxes);
        });
  const onScroll = (event: Event): void => {
    if (event.currentTarget instanceof HTMLElement) settle([event.currentTarget]);
  };
  return {
    watch: boxes => {
      // The pairs are kept: when the box is let go, its table may already be another one, and the old one must not stay watched.
      const pairs = boxes.map((box): readonly [HTMLElement, Element | null] => [box, box.firstElementChild]);
      for (const [box, table] of pairs) {
        box.addEventListener('scroll', onScroll, { passive: true });
        owner.set(box, box);
        observer?.observe(box);
        if (table !== null) {
          owner.set(table, box);
          observer?.observe(table);
        }
      }
      return () => {
        for (const [box, table] of pairs) {
          box.removeEventListener('scroll', onScroll);
          observer?.unobserve(box);
          if (table !== null) observer?.unobserve(table);
        }
      };
    },
  };
};

let shared: WideTableMarks | undefined;
const marks = (): WideTableMarks => {
  shared ??= createWideTableMarks(typeof ResizeObserver === 'function' ? ResizeObserver : undefined);
  return shared;
};

/** `drawn`: what is on screen now; a new drawing is looked through again. */
export const useWideTables = (message: RefObject<HTMLElement | null>, drawn: unknown): void => {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the tables on screen change with the drawing
  useEffect(() => {
    const boxes = [...(message.current?.querySelectorAll<HTMLElement>('.table-wrap') ?? [])];
    return boxes.length === 0 ? undefined : marks().watch(boxes);
  }, [message, drawn]);
};
