/**
 * HOW MUCH OF A TEXT LIES UNDER THE ROW THAT STICKS AT THE FOOT of the same box (the yes to a design or a spec): written on the box both stand in as `--fy-foot-over`, so that what
 * sticks at the foot of the text inside it (a phone's small card of a chart, `cards-in-sight.css` of the conversation part) stands over that row and not behind it.
 */
import { type RefObject, useLayoutEffect } from 'react';

/**
 * `there`: whether the row is drawn. What is written is where something else may stick: the row's height and where the row itself sticks. A row that stands in the
 * text and does not stick says nothing, so that what a row further out has said stays true: a document in an item has a row of its own, empty while the item's is used.
 */
export const useFootOver = (foot: RefObject<HTMLElement | null>, there: boolean): void => {
  useLayoutEffect(() => {
    const row = foot.current;
    const box = row?.parentElement ?? null;
    if (!there || row === null || box === null) return undefined;
    const say = (): void => {
      const { bottom, position } = getComputedStyle(row);
      if (position !== 'sticky' || row.offsetHeight === 0) box.style.removeProperty('--fy-foot-over');
      else box.style.setProperty('--fy-foot-over', `${String(row.offsetHeight + (Number.parseFloat(bottom) || 0))}px`);
    };
    say();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(say);
    watch?.observe(row, { box: 'border-box' });
    return () => {
      watch?.disconnect();
      box.style.removeProperty('--fy-foot-over');
    };
  }, [foot, there]);
};
