import { type RowInView, rowsInView } from './rows-in-view.ts';

/** THE LINE A PERSON READS: the first row in view, where it is to stand, and where the chat was scrolled to when it was noted. */
export interface ReadingLine extends RowInView {
  readonly scrollTop: number;
}

export const readingLine = (viewport: HTMLElement): ReadingLine | null => {
  const [first] = rowsInView(viewport);
  return first === undefined ? null : { ...first, scrollTop: viewport.scrollTop };
};

/** Has nobody scrolled since the line was noted: no person, not the chat itself and no browser that holds the line on its own? */
export const unscrolled = (viewport: HTMLElement, line: ReadingLine): boolean =>
  Math.abs(viewport.scrollTop - line.scrollTop) < 1;

/** How far the line went from where it is to stand: rows above it got another height. `undefined` where its row is gone. */
export function lineMoved(viewport: HTMLElement, line: ReadingLine): number | undefined {
  const { top, height } = line.row.getBoundingClientRect();
  if (!line.row.isConnected || height === 0) return undefined;
  return top - viewport.getBoundingClientRect().top - line.at;
}
