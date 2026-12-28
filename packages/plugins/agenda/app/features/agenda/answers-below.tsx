/** ANSWERS UNDER THE EDGE: a long list of answers ends below the message box on a phone, and its last one is often the "No". One line then says how many. */
import { type RefCallback, useCallback } from 'react';

/** How many answers end below the edge now; undefined for an item whose answers all fit, which has no row for the line. */
type Tell = (below: number | undefined) => void;

/** Two boxes that meet on a part of a pixel do not cut each other. */
const A_HAIR = 1;

/**
 * Watches the answers of a list (`keys`: which ones) while its sheet scrolls and grows. A half seen answer counts; one in a closed tab does not.
 * WHETHER THERE IS A ROW is the item's alone: would all answers fit, unscrolled and without the row? So the row never makes itself needed, and it
 * neither comes nor goes under a finger that scrolls.
 */
export const useAnswersWatched = (keys: string, tell: Tell | undefined): RefCallback<HTMLElement> =>
  useCallback(
    node => {
      const sheet = node?.closest<HTMLElement>('.fy-ask-sheet');
      if (node === null || sheet == null || keys === '' || tell === undefined) return;
      const look = (): void => {
        const ends = [...node.querySelectorAll('[data-answer]')]
          .filter(answer => answer.getClientRects().length > 0)
          .map(answer => answer.getBoundingClientRect().bottom - A_HAIR);
        const edge = sheet.getBoundingClientRect().bottom;
        const row = sheet.parentElement?.querySelector<HTMLElement>('[data-answers-below]')?.offsetHeight ?? 0;
        const fits = ends.every(end => end + sheet.scrollTop <= edge + row);
        tell(fits ? undefined : ends.filter(end => end > edge).length);
      };
      look();
      const grows = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(look);
      for (const each of [sheet, ...sheet.children]) grows?.observe(each);
      sheet.addEventListener('scroll', look, { passive: true });
      return () => {
        grows?.disconnect();
        sheet.removeEventListener('scroll', look);
        tell(undefined);
      };
    },
    [keys, tell],
  );

/** The number alone, and only words: a press here would jump over what stands before the answers. */
export const AnswersBelow = ({ below }: { readonly below: number }) => (
  <p aria-hidden="true" className="fy-ask-answers-below" data-answers-below={below}>
    {below === 0 ? null : `${String(below)} answer${below === 1 ? '' : 's'} below`}
  </p>
);
