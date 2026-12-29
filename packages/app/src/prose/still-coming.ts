import { PENDING_PROSE_ATTRIBUTE } from './pending-prose.ts';

/**
 * The attribute a drawing carries while it is still being made, or while nobody knows yet whether it is near enough to the screen to be made. When it is
 * there it takes more room than before and pushes what stands under it down. One far from the screen carries none: it is made when the reader comes.
 */
export const COMING_DRAWING_ATTRIBUTE = 'data-fy-drawing-coming';

/** The place of a drawing in a text somebody says yes to; it stands there from the first moment, before anything of the drawing does. */
export const DRAWING_PLACE_ATTRIBUTE = 'data-page-drawing';

/** How long the end of a text stays in sight before the text counts as read. */
export const END_STAYS_MS = 1000;

/** Whether the text in `around` has a drawing at all. The end of one that has none cannot be pushed away. */
export const holdsDrawing = (around: Element | null): boolean =>
  around?.querySelector(`[${DRAWING_PLACE_ATTRIBUTE}]`) != null;

/**
 * Whether something in `around` is still on its way and will move the end of its text: then that end, in sight now, is only a blink, and a yes that
 * waits for it goes on waiting. A drawing that failed, or whose time was over, says that it is not coming any more, as one does that waits for a press.
 * One that is made but whose picture is not laid out yet takes no room so far, so it is on its way too.
 */
export const isStillComing = (around: Element | null): boolean =>
  around !== null &&
  (around.querySelector(`[${PENDING_PROSE_ATTRIBUTE}], [${COMING_DRAWING_ATTRIBUTE}]`) !== null ||
    [...around.querySelectorAll<HTMLImageElement>('img[data-fy-render-diagram]')].some(each => !each.complete));
