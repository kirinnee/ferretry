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
 * Whether something in `around` is still on its way and will move the end of its text. A drawing that failed, or whose time was over, says that it is not
 * coming any more, as one does that waits for a press.
 */
const isStillComing = (around: Element): boolean =>
  around.querySelector(`[${PENDING_PROSE_ATTRIBUTE}], [${COMING_DRAWING_ATTRIBUTE}]`) !== null;

/** So often it is looked at in the time the end has to stay. */
export const END_LOOKS = 5;

/**
 * Says once that the `end` of `text` stood still for {@link END_STAYS_MS}, with nothing in the text on its way: an end in sight before a diagram is there is only
 * a blink. Looked at in short steps, because a diagram that came just before the time was over would else not be known: whenever one is on its way, or the end has
 * another place in its text than at the look before, the time begins anew. Where the end is on the SCREEN is the caller's to ask, last. Answers how to stop.
 */
export const whenEndStands = (text: Element, end: Element, stands: () => void): (() => void) => {
  const place = (): number => end.getBoundingClientRect().top - text.getBoundingClientRect().top;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let before = place();
  let calm = 0;
  const step = (): void => {
    timer = setTimeout(() => {
      const now = place();
      calm = isStillComing(text) || Math.abs(now - before) > 1 ? 0 : calm + 1;
      before = now;
      if (calm < END_LOOKS) step();
      else stands();
    }, END_STAYS_MS / END_LOOKS);
  };
  step();
  return () => clearTimeout(timer);
};
