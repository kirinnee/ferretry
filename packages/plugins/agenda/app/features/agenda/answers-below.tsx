/** ANSWERS UNDER THE EDGE: a long list of answers ends below the message box on a phone, and its last one is often the "No". One line then says how many. */
import { type RefCallback, useCallback, useState } from 'react';

type Tell = (below: number) => void;

/** Watches the answers of a list (`keys`: which ones) and tells how many end below the sheet's edge, a half seen one too. None in a closed tab, and none where the browser cannot tell. */
export const useAnswersWatched = (keys: string, tell: Tell | undefined): RefCallback<HTMLElement> =>
  useCallback(
    node => {
      if (node === null || keys === '' || tell === undefined || typeof IntersectionObserver === 'undefined') return;
      const below = new Set<Element>();
      const observer = new IntersectionObserver(
        seen => {
          for (const { target, intersectionRatio, boundingClientRect, rootBounds } of seen)
            if (rootBounds !== null && intersectionRatio < 1 && boundingClientRect.bottom > rootBounds.bottom)
              below.add(target);
            else below.delete(target);
          tell(below.size);
        },
        { root: node.closest('.fy-ask-sheet'), threshold: [0, 1] },
      );
      for (const answer of node.querySelectorAll('[data-answer]')) observer.observe(answer);
      return () => {
        observer.disconnect();
        tell(0);
      };
    },
    [keys, tell],
  );

/** How many answers of the open item are below; undefined while none ever was, so that an item whose answers all fit has no row for the line. */
export const useAnswersBelow = (item: string): readonly [below: number | undefined, tell: Tell] => {
  const [last, setLast] = useState<{ readonly item: string; readonly below: number }>();
  const tell = useCallback<Tell>(
    below => setLast(before => (below === 0 && before?.item !== item ? undefined : { item, below })),
    [item],
  );
  return [last?.item === item ? last.below : undefined, tell];
};

/** The number alone, and only words: a press here would jump over what stands before the answers. With none left the row stays, so nothing moves under a finger. */
export const AnswersBelow = ({ below }: { readonly below: number }) => (
  <p aria-hidden="true" className="fy-ask-answers-below" data-answers-below={below}>
    {below === 0 ? null : `${String(below)} answer${below === 1 ? '' : 's'} below`}
  </p>
);
