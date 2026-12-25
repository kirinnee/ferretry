/**
 * WHAT IS DRAWN STAYS DRAWN when the link turns slow. A "Tap to load" button saves the bytes nobody asked for yet; taking away
 * a picture whose bytes are here (or on their way) saves nothing, and takes the viewer open over it, a page's state or a
 * terminal's text away from the person who is reading it.
 *
 * Only the content knows when that is, so the content says it: {@link useKeepDrawn} holds the `TapToLoad` above it (and the
 * ones above that) for as long as `drawn` is true. What has asked for nothing yet holds nothing and turns into a button. So
 * does what failed while nobody had tapped: its button is a way to ask again. After a tap a failure stays, with its reason.
 */

import { createContext, useContext, useEffect } from 'react';

/** What a `TapToLoad` tells the content under it, the `TapToLoad`s of its single pictures included. */
export interface TapAbove {
  /** Holds the content on screen; the returned function lets it go. */
  readonly keep: () => () => void;
  /** The person asked for all of it: nothing under it asks for a second tap. */
  readonly tapped: boolean;
}

/** The `TapToLoad` above; outside one there is nothing to hold and nothing was tapped. */
export const TapAboveContext = createContext<TapAbove>({ keep: () => () => undefined, tapped: false });

/** Heavy content calls this with whether it is drawn, or has asked for its bytes. */
export const useKeepDrawn = (drawn: boolean): void => {
  const { keep } = useContext(TapAboveContext);
  useEffect(() => (drawn ? keep() : undefined), [drawn, keep]);
};
