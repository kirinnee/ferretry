import { createContext, type ReactNode, useContext } from 'react';

const Here = createContext(false);

/**
 * AROUND AN ITEM A FERRET RAISED FOR ITSELF: `%merge:owner/repo#7` alone in a paragraph of its own words may be a card the person merges on. The
 * places that draw those words ask (`useMergeCardsHere`); every other text on the page (a plan, a task's page, an answer) does not, and stays as it is.
 */
export function MergeCardsHere({ when, children }: { readonly when: boolean; readonly children: ReactNode }) {
  return <Here.Provider value={when}>{children}</Here.Provider>;
}

/** The props for a `WorkProse` that draws the ferret's own words and may hold such a card. */
export const useMergeCardsHere = (): { readonly mergeCards?: true; readonly by?: 'ferret' } =>
  useContext(Here) ? { mergeCards: true, by: 'ferret' } : {};

/** Whether `text` holds a card or a live task where one may stand: such a text is never folded, for the fold would cut it in the middle. */
export const useHoldsBox = (text: string): boolean => useContext(Here) && /%merge:|\[\[(?:task|board):/u.test(text);

/** The prop for one that draws the ferret's own words and never a card. Anywhere else nobody says whose they are (`ProseProps.by`). */
export const useFerretsWordsHere = (): { readonly by?: 'ferret' } => (useContext(Here) ? { by: 'ferret' } : {});
