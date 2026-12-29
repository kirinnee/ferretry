import { createContext, type ReactNode, useContext } from 'react';

const Here = createContext(false);

/**
 * AROUND AN ITEM A FERRET RAISED FOR ITSELF: `%merge:owner/repo#7` alone in a paragraph of its own words may be a card the person merges on. The
 * places that draw those words ask (`useMergeCardsHere`); every other text on the page (a plan, a task's page, an answer) does not, and stays as it is.
 */
export function MergeCardsHere({ when, children }: { readonly when: boolean; readonly children: ReactNode }) {
  return <Here.Provider value={when}>{children}</Here.Provider>;
}

/** The prop for a `WorkProse` that draws the ferret's own words. */
export const useMergeCardsHere = (): { readonly mergeCards?: true } => (useContext(Here) ? { mergeCards: true } : {});
