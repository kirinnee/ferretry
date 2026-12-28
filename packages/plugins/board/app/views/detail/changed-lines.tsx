/**
 * THE LINES BESIDE WHAT CHANGED in a page since it was last read. They lie over the page's edge and are measured from its headings: the text is
 * drawn whole and as it is, so nothing moves when the older text arrives.
 */
import { findHeading } from '@ferretry/app';
import { type ReactNode, type RefObject, useEffect, useMemo, useState } from 'react';
import { changedParts, type PageHeading } from '../../lib/doc-pages.ts';

interface Line {
  readonly top: number;
  readonly height: number;
}

export function ChangedLines({
  text,
  end,
  before,
  now,
}: {
  /** The box the page is drawn in; the lines are placed in it. */
  readonly text: RefObject<HTMLElement | null>;
  /** Stands right after the page's text. */
  readonly end: RefObject<HTMLElement | null>;
  readonly before: string;
  readonly now: string;
}): ReactNode {
  const parts = useMemo(() => changedParts(before, now), [before, now]);
  const [lines, setLines] = useState<readonly Line[]>([]);
  // Not a layout effect: this stands inside the box, whose own ref is set after it.
  useEffect(() => {
    const box = text.current;
    if (box === null) return;
    const measure = (): void => {
      const start = box.getBoundingClientRect().top;
      const topOf = ({ id, nth }: PageHeading): number | undefined => {
        const top = findHeading(box, id, nth)?.getBoundingClientRect().top;
        return top === undefined ? undefined : top - start;
      };
      const next = parts.flatMap(({ from, to }): Line[] => {
        const top = from === null ? 0 : topOf(from);
        const bottom = to === null ? (end.current?.getBoundingClientRect().top ?? start) - start : topOf(to);
        return top === undefined || bottom === undefined || bottom <= top ? [] : [{ top, height: bottom - top }];
      });
      setLines(old => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // The page is drawn in steps (its prose, then its pictures), and every step changes its height.
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [text, end, parts]);
  return lines.map(({ top, height }) => (
    <span aria-hidden="true" className="fy-work-doc__changed" key={top} style={{ top, height }} />
  ));
}
