import type { ChatScroll } from '@ferretry/app';

/** A row of the chat and how far under the top edge of the window it begins. */
export interface RowInView {
  readonly row: HTMLElement;
  readonly at: number;
}

/** The name every row carries, the same at every opening. */
const ROWS = '[data-transcript-row]';
/** How many rows are named: where the first is folded away or gone at the next opening, the one under it is there. */
const NAMED = 4;

/**
 * The rows that begin in the window, from the top, or the one that fills it. Only the pieces in view are asked for their rows: a piece out of sight
 * has no layout, and asking one of its rows would make the browser lay it out.
 */
export function rowsInView(viewport: HTMLElement): readonly RowInView[] {
  const { top: edge, bottom: foot } = viewport.getBoundingClientRect();
  const found: RowInView[] = [];
  let filling: RowInView | undefined;
  for (const piece of viewport.querySelectorAll('[data-transcript-piece]')) {
    const box = piece.getBoundingClientRect();
    // No height: an older page that is held back until it is measured.
    if (box.height === 0 || box.bottom <= edge) continue;
    if (box.top >= foot) break;
    for (const row of piece.querySelectorAll<HTMLElement>(ROWS)) {
      const { top, bottom, height } = row.getBoundingClientRect();
      if (height === 0 || bottom <= edge) continue;
      if (top >= foot || found.length === NAMED) break;
      if (top >= edge) found.push({ row, at: top - edge });
      else filling ??= { row, at: top - edge };
    }
  }
  return found.length > 0 || filling === undefined ? found : [filling];
}

/** How far the first of the kept rows that is drawn stands from where it stood; `undefined` where none of them is. */
export function offFromKept(viewport: HTMLElement, kept: NonNullable<ChatScroll['rows']>): number | undefined {
  const names = new Set(kept.map(({ row }) => row));
  const drawn = new Map<string, DOMRect>();
  for (const row of viewport.querySelectorAll<HTMLElement>(ROWS)) {
    const name = row.dataset.transcriptRow ?? '';
    if (names.has(name)) drawn.set(name, row.getBoundingClientRect());
  }
  const edge = viewport.getBoundingClientRect().top;
  for (const { row, at } of kept) {
    const box = drawn.get(row);
    if (box !== undefined && box.height > 0) return box.top - edge - at;
  }
  return undefined;
}
