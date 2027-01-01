/** THE LINE A PERSON READS: the row they look at, and where it is to stand. */
export interface ReadingLine {
  readonly row: Element;
  /** How far under the top edge of the chat the row begins. */
  readonly at: number;
  readonly scrollTop: number;
}

const ROWS = '[data-transcript-kind]';

/**
 * The first row that begins in view, or the one that fills it. Only the pieces in view are asked for their rows: a piece out of sight has no
 * layout, and asking one of its rows would make the browser lay it out.
 */
export function readingLine(viewport: HTMLElement): ReadingLine | null {
  const { top: edge, bottom: foot } = viewport.getBoundingClientRect();
  let filling: ReadingLine | null = null;
  for (const piece of viewport.querySelectorAll('[data-transcript-piece]')) {
    const box = piece.getBoundingClientRect();
    if (box.height === 0 || box.bottom <= edge) continue;
    if (box.top >= foot) break;
    for (const row of piece.querySelectorAll(ROWS)) {
      const { top, bottom, height } = row.getBoundingClientRect();
      if (height === 0 || bottom <= edge) continue;
      if (top >= foot) break;
      const line = { row, at: top - edge, scrollTop: viewport.scrollTop };
      if (top >= edge) return line;
      filling ??= line;
    }
  }
  return filling;
}

/** Has nobody scrolled since the line was noted: no person, not the chat itself and no browser that holds the line on its own? */
export const unscrolled = (viewport: HTMLElement, line: ReadingLine): boolean =>
  Math.abs(viewport.scrollTop - line.scrollTop) < 1;

/** How far the line went from where it is to stand: rows above it got another height. `undefined` where its row is gone. */
export function lineMoved(viewport: HTMLElement, line: ReadingLine): number | undefined {
  const { top, height } = line.row.getBoundingClientRect();
  if (!line.row.isConnected || height === 0) return undefined;
  return top - viewport.getBoundingClientRect().top - line.at;
}
