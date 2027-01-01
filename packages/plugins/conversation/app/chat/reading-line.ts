/** THE LINE A PERSON READS: the row they look at, and where it stood at the last look. */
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

/**
 * How far the line went although nobody scrolled: rows above it got another height. Nothing where the chat was scrolled since the last look (by a
 * person, by the chat or by a browser that holds the line itself) or where the row is gone.
 */
export function lineMoved(viewport: HTMLElement, line: ReadingLine): number {
  if (!line.row.isConnected || Math.abs(viewport.scrollTop - line.scrollTop) > 1) return 0;
  const { top, height } = line.row.getBoundingClientRect();
  if (height === 0) return 0;
  const moved = top - viewport.getBoundingClientRect().top - line.at;
  return Math.abs(moved) < 1 ? 0 : moved;
}
